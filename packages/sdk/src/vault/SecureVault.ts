import { fromBinary } from '@bufbuild/protobuf'
import { getKeygenThreshold } from '@vultisig/core-mpc/getKeygenThreshold'
import { fromCommVault } from '@vultisig/core-mpc/types/utils/commVault'
import { VaultSchema } from '@vultisig/core-mpc/types/vultisig/vault/v1/vault_pb'
import { vaultContainerFromString } from '@vultisig/core-mpc/vault/utils/vaultContainerFromString'
import { Vault as CoreVault } from '@vultisig/core-mpc/vault/Vault'
import { decryptVaultBackupWithPassword } from '@vultisig/lib-utils/encryption/vaultBackup/decryptVaultBackupWithPassword'
import { fromBase64 } from '@vultisig/lib-utils/fromBase64'

import type { SdkContext, VaultContext } from '../context/SdkContext'
import { randomUUID } from '../crypto'
import { RelaySigningService } from '../services/RelaySigningService'
import { SecureVaultCreationService, type SecureVaultCreationStep } from '../services/SecureVaultCreationService'
import type {
  Signature,
  SignBytesOptions,
  SigningMode,
  SigningPayload,
  SigningStep,
  VaultCreationStep,
  VaultData,
} from '../types'
import { normalizeToHex } from '../utils/bytes'
import { computeNotificationVaultId } from '../utils/computeNotificationVaultId'
import { createVaultBackup } from '../utils/export'
import { canonicalizeVaultData } from './utils/canonicalizeVaultData'
import { toSupportedChains } from './utils/toSupportedChains'
import { VaultBase } from './VaultBase'
import { VaultError, VaultErrorCode } from './VaultError'

/**
 * SecureVault - Multi-device MPC vault
 *
 * Secure vaults use multi-device threshold signature scheme with 2/3 majority threshold.
 * They can be encrypted or unencrypted.
 *
 * Key characteristics:
 * - Can be encrypted or unencrypted (isEncrypted varies)
 * - 2/3 majority threshold (ceil(n*2/3)) for n signers
 * - Currently supports 'relay' signing mode
 * - Does NOT support 'fast' signing mode
 *
 * @todo Implement 'local' signing mode for direct device-to-device MPC
 *       without relay server (requires LocalSigningService)
 */
export class SecureVault extends VaultBase {
  private readonly context: VaultContext

  /**
   * Private constructor - use SecureVault.create() or SecureVault.fromStorage() instead.
   * @internal
   */
  private constructor(
    vaultId: string,
    name: string,
    vultFileContent: string,
    context: VaultContext,
    parsedVaultData?: CoreVault
  ) {
    super(vaultId, name, vultFileContent, context, parsedVaultData)
    this.context = context
  }

  /**
   * Secure vaults currently support relay signing mode.
   * Local signing mode is planned for future implementation.
   */
  get availableSigningModes(): SigningMode[] {
    return ['relay']
  }

  /**
   * Secure vaults use 2/3 majority threshold for n signers
   * Example: 2 signers → threshold of 2, 3 signers → threshold of 2
   */
  get threshold(): number {
    return getKeygenThreshold(this.coreVault.signers.length)
  }

  /**
   * Sign a transaction using relay signing mode
   *
   * This method coordinates multi-device MPC signing via the relay server.
   * It will display a QR code for mobile device pairing and emit progress events.
   *
   * @param payload - Transaction payload to sign (must include messageHashes)
   * @param options - Signing options including callbacks for QR and device joining
   * @returns Signature from multi-device coordination
   *
   * @example
   * ```typescript
   * vault.on('qrCodeReady', ({ qrPayload }) => displayQR(qrPayload))
   * vault.on('deviceJoined', ({ deviceId, totalJoined, required }) => {
   *   console.log(`${totalJoined}/${required} devices ready`)
   * })
   * const signature = await vault.sign(payload)
   * ```
   */
  async sign(
    payload: SigningPayload,
    options: {
      signal?: AbortSignal
      onQRCodeReady?: (qrPayload: string, sessionId: string) => void
      onDeviceJoined?: (deviceId: string, totalJoined: number, required: number, sessionId: string) => void
    } = {}
  ): Promise<Signature> {
    const sessionId = randomUUID()

    try {
      // Ensure keyShares are loaded (will decrypt if encrypted)
      await this.ensureKeySharesLoaded()

      // Get WalletCore for chain utilities
      const walletCore = await this.wasmProvider.getWalletCore()

      // Create relay signing service
      const relaySigningService = new RelaySigningService(this.context.serverManager.messageRelay)

      // Sign using relay service with event emission
      const signature = await relaySigningService.signWithRelay(this.coreVault, payload, walletCore, {
        sessionId,
        signal: options.signal,
        onProgress: (step: SigningStep) => {
          this.emit('signingProgress', { step, sessionId })
        },
        onQRCodeReady: qrPayload => {
          this.handleQRCodeReady(qrPayload, sessionId, options.onQRCodeReady)
        },
        onDeviceJoined: (deviceId, totalJoined, required) => {
          this.emit('deviceJoined', {
            deviceId,
            totalJoined,
            required,
            sessionId,
          })
          options.onDeviceJoined?.(deviceId, totalJoined, required, sessionId)
        },
      })

      // Emit completion event
      this.emit('transactionSigned', { signature, payload, sessionId })

      return signature
    } catch (error) {
      this.emitSigningError(sessionId, error)
      throw error
    }
  }

  private handleQRCodeReady(
    qrPayload: string,
    sessionId: string,
    onQRCodeReady?: (qrPayload: string, sessionId: string) => void
  ): void {
    this.emit('qrCodeReady', {
      qrPayload,
      action: 'keysign',
      sessionId,
    })
    void this.notifyDevices(qrPayload)
    onQRCodeReady?.(qrPayload, sessionId)
  }

  private emitSigningError(sessionId: string, error: unknown): void {
    const normalizedError = error instanceof Error ? error : new Error(String(error))

    if (normalizedError.name === 'AbortError') {
      this.emit('signingCancelled', { sessionId, error: normalizedError })
    } else {
      this.emit('signingFailed', { sessionId, error: normalizedError })
    }
    this.emit('error', normalizedError)
  }

  /**
   * ponytail: notify the vault's registered devices (mobile/laptop) that a
   * keysign QR is ready, so a co-signer gets a native push instead of manually
   * watching for the QR. The keysign path (RelaySigningService) never called
   * this; it only generated the QR + polled the relay. Best-effort: swallows
   * errors and no-ops when no push service / keys / registered devices.
   * vault_id MUST be computeNotificationVaultId (SHA256(utf8(ecdsa+chainCode))),
   * NOT the raw pubkey — that mismatch was why pushes never landed.
   */
  private async notifyDevices(qrPayload: string): Promise<void> {
    try {
      const push = this.context.pushNotificationService
      const ecdsa = this.coreVault.publicKeys?.ecdsa
      const chainCode = this.coreVault.hexChainCode
      if (!push || !ecdsa || !chainCode) return
      const vaultId = await computeNotificationVaultId(ecdsa, chainCode)
      await push.notifyVaultMembers({
        vaultId,
        vaultName: this.coreVault.name,
        localPartyId: this.coreVault.localPartyId,
        qrCodeData: qrPayload,
      })
    } catch (error) {
      // push is a convenience layer — never let it break signing
      this.emit('error', error as Error)
    }
  }

  /**
   * Sign arbitrary pre-hashed bytes using relay signing mode
   *
   * This method coordinates multi-device MPC signing for raw bytes via the relay server.
   * It will display a QR code for mobile device pairing and emit progress events.
   *
   * @param options - Sign bytes options (data and chain)
   * @param signingOptions - Signing options including callbacks for QR and device joining
   * @returns Signature result
   *
   * @example
   * ```typescript
   * const messageHash = '0x...' // Pre-hashed data
   * const signature = await vault.signBytes(
   *   { data: messageHash, chain: 'Ethereum' },
   *   { onQRCodeReady: (qr) => displayQR(qr) }
   * )
   * ```
   */
  async signBytes(
    options: SignBytesOptions,
    signingOptions: {
      signal?: AbortSignal
      onQRCodeReady?: (qrPayload: string, sessionId: string) => void
      onDeviceJoined?: (deviceId: string, totalJoined: number, required: number, sessionId: string) => void
    } = {}
  ): Promise<Signature> {
    const sessionId = randomUUID()

    try {
      // Normalize input to hex string
      const messageHash = normalizeToHex(options.data)

      // Ensure keyShares are loaded (will decrypt if encrypted)
      await this.ensureKeySharesLoaded()

      // Get WalletCore for chain utilities
      const walletCore = await this.wasmProvider.getWalletCore()

      // Create relay signing service
      const relaySigningService = new RelaySigningService(this.context.serverManager.messageRelay)

      // Sign using relay service with event emission
      const signature = await relaySigningService.signBytesWithRelay(
        this.coreVault,
        {
          messageHashes: [messageHash],
          chain: options.chain,
        },
        walletCore,
        {
          sessionId,
          signal: signingOptions.signal,
          onProgress: (step: SigningStep) => {
            this.emit('signingProgress', { step, sessionId })
          },
          onQRCodeReady: qrPayload => {
            this.handleQRCodeReady(qrPayload, sessionId, signingOptions.onQRCodeReady)
          },
          onDeviceJoined: (deviceId, totalJoined, required) => {
            this.emit('deviceJoined', {
              deviceId,
              totalJoined,
              required,
              sessionId,
            })
            signingOptions.onDeviceJoined?.(deviceId, totalJoined, required, sessionId)
          },
        }
      )

      // Emit signing complete event
      this.emit('transactionSigned', {
        signature,
        payload: {
          chain: options.chain,
          transaction: null,
          messageHashes: [messageHash],
        },
        sessionId,
      })

      return signature
    } catch (error) {
      this.emitSigningError(sessionId, error)

      if (error instanceof VaultError) {
        throw error
      }

      throw new VaultError(
        VaultErrorCode.SigningFailed,
        `signBytes failed: ${(error as Error).message}`,
        error as Error
      )
    }
  }

  /**
   * Ensure keyShares are loaded into memory
   *
   * Secure vaults can be encrypted or unencrypted:
   * - If encrypted: Decrypt with password
   * - If unencrypted: Load directly
   */
  protected async ensureKeySharesLoaded(): Promise<void> {
    // Check if keyShares are already loaded
    if (
      this.coreVault.keyShares.ecdsa &&
      this.coreVault.keyShares.ecdsa.length > 0 &&
      this.coreVault.keyShares.eddsa &&
      this.coreVault.keyShares.eddsa.length > 0
    ) {
      return // Already loaded
    }

    // Check if vault file content is available
    if (!this.vaultData.vultFileContent || this.vaultData.vultFileContent.trim().length === 0) {
      throw new VaultError(VaultErrorCode.InvalidVault, 'Vault file content is empty. Cannot load keyShares.')
    }

    // Parse vault file to get keyShares
    const container = vaultContainerFromString(this.vaultData.vultFileContent.trim())

    let vaultBase64: string

    // Check encryption status at call site
    if (this.vaultData.isEncrypted) {
      // Get password and decrypt
      const password = await this.resolvePassword()

      const encryptedData = fromBase64(container.vault)
      let decryptedBuffer: Buffer
      try {
        decryptedBuffer = decryptVaultBackupWithPassword(password, encryptedData)
      } catch (error) {
        throw new VaultError(
          VaultErrorCode.InvalidConfig,
          'Failed to unlock vault: could not decrypt vault with the provided password',
          error as Error
        )
      }

      vaultBase64 = Buffer.from(decryptedBuffer).toString('base64')
    } else {
      // No decryption needed
      vaultBase64 = container.vault
    }

    // Parse inner Vault protobuf
    const vaultBinary = fromBase64(vaultBase64)
    const vaultProtobuf = fromBinary(VaultSchema, vaultBinary)
    const parsedVault = fromCommVault(vaultProtobuf)

    // Update CoreVault with keyShares
    this.coreVault.keyShares = parsedVault.keyShares
    if (parsedVault.keyShareMldsa) {
      this.coreVault.keyShareMldsa = parsedVault.keyShareMldsa
    }
    if (parsedVault.legacyMldsa44) {
      this.coreVault.legacyMldsa44 = parsedVault.legacyMldsa44
    }

    // Emit unlocked event (even for unencrypted vaults, keyShares are now loaded)
    this.emit('unlocked', { vaultId: this.id })
  }

  /**
   * Create a new secure vault (multi-device MPC).
   *
   * This method orchestrates the multi-device keygen ceremony:
   * 1. Generates a QR code for mobile app pairing
   * 2. Waits for all devices to join
   * 3. Runs DKLS (ECDSA) + Schnorr (EdDSA) keygen
   * 4. Returns the created vault
   *
   * @param context - SDK context with all dependencies
   * @param options - Vault creation options
   * @returns Promise resolving to vault instance, ID, and session ID
   *
   * @example
   * ```typescript
   * const { vault, vaultId, sessionId } = await SecureVault.create(
   *   sdkContext,
   *   {
   *     name: 'My Secure Wallet',
   *     devices: 3,
   *     onProgress: (step) => console.log(step.message),
   *     onQRCodeReady: (qrPayload) => displayQR(qrPayload),
   *     onDeviceJoined: (id, joined, required) => console.log(`${joined}/${required}`)
   *   }
   * )
   * ```
   */
  static async create(
    context: SdkContext,
    options: {
      /** Vault name */
      name: string
      /** Optional password for vault encryption (secure vaults can be unencrypted) */
      password?: string
      /** Total number of devices participating (including this one) */
      devices: number
      /** Signing threshold - defaults to 2/3 majority (ceil(devices*2/3)) */
      threshold?: number
      /** AbortSignal for cancellation */
      signal?: AbortSignal
      /** Progress callback */
      onProgress?: (step: VaultCreationStep) => void
      /** Callback when QR code is ready for display */
      onQRCodeReady?: (qrPayload: string) => void
      /** Callback when a device joins the session */
      onDeviceJoined?: (deviceId: string, totalJoined: number, required: number) => void
      /** Enable batched MPC ceremonies for this vault creation. */
      tssBatching?: boolean
    }
  ): Promise<{
    vault: SecureVault
    vaultId: string
    sessionId: string
  }> {
    const reportProgress = (step: VaultCreationStep) => {
      if (options.signal?.aborted) {
        throw new Error('Operation aborted')
      }
      options.onProgress?.(step)
    }

    try {
      // Step 1: Create SecureVaultCreationService (relay URL from SDK context)
      const creationService = new SecureVaultCreationService(context.serverManager.messageRelay)

      // Step 2: Map progress callbacks
      const mapProgress = (step: SecureVaultCreationStep): VaultCreationStep => ({
        step:
          step.step === 'keygen_ecdsa' || step.step === 'keygen_eddsa' || step.step === 'finalizing'
            ? 'keygen'
            : step.step === 'complete'
              ? 'complete'
              : 'initializing',
        progress: step.progress,
        message: step.message,
      })

      // Step 3: Run multi-device keygen ceremony
      const result = await creationService.createVault({
        name: options.name,
        password: options.password,
        devices: options.devices,
        threshold: options.threshold,
        signal: options.signal,
        onProgress: step => reportProgress(mapProgress(step)),
        onQRCodeReady: options.onQRCodeReady,
        onDeviceJoined: options.onDeviceJoined,
        tssBatching: options.tssBatching ?? context.config.tssBatching,
      })

      // Step 4: Generate .vult backup file
      reportProgress({
        step: 'complete',
        progress: 92,
        message: 'Creating backup file',
      })

      const vultContent = options.password
        ? await createVaultBackup(result.vault, options.password)
        : await createVaultBackup(result.vault)

      // Step 5: Build VaultContext from SdkContext
      const vaultContext: VaultContext = {
        storage: context.storage,
        config: context.config,
        serverManager: context.serverManager,
        passwordCache: context.passwordCache,
        wasmProvider: context.wasmProvider,
        pushNotificationService: context.pushNotificationService,
      }

      // Step 6: Instantiate vault
      reportProgress({
        step: 'complete',
        progress: 96,
        message: 'Creating vault instance',
      })

      const vaultInstance = new SecureVault(
        result.vaultId,
        result.vault.name,
        vultContent,
        vaultContext,
        result.vault // Pre-parsed vault data
      )

      // Step 7: Cache password if provided
      if (options.password) {
        context.passwordCache.set(result.vaultId, options.password)
      }

      // Step 8: Complete
      reportProgress({
        step: 'complete',
        progress: 100,
        message: 'Secure vault created successfully',
      })

      return {
        vault: vaultInstance,
        vaultId: result.vaultId,
        sessionId: result.sessionId,
      }
    } catch (error) {
      // Wrap errors with context
      if (error instanceof Error) {
        throw new VaultError(VaultErrorCode.CreateFailed, `Failed to create secure vault: ${error.message}`, error)
      }
      throw error
    }
  }

  /**
   * Create a SecureVault instance from imported .vult file content
   *
   * @param vaultId - Vault ID (ECDSA public key)
   * @param vultContent - The .vult file content
   * @param parsedVault - Pre-parsed CoreVault data
   * @param context - Vault context with dependencies
   * @internal Used by VaultManager.importVault()
   */
  static fromImport(
    vaultId: string,
    vultContent: string,
    parsedVault: CoreVault,
    context: VaultContext,
    persistedVaultData?: VaultData
  ): SecureVault {
    const vault = new SecureVault(vaultId, parsedVault.name, vultContent, context, parsedVault)
    if (persistedVaultData) vault.setPersistedBaseline(persistedVaultData)
    return vault
  }

  /**
   * Reconstruct a SecureVault instance from stored VaultData
   *
   * @param vaultData - Stored vault data
   * @param context - Vault context with dependencies
   */
  static fromStorage(vaultData: VaultData, context: VaultContext, persisted = true): SecureVault {
    vaultData = canonicalizeVaultData(vaultData)

    // Validate vault type
    if (vaultData.type !== 'secure') {
      throw new VaultError(VaultErrorCode.InvalidVault, `Cannot create SecureVault from ${vaultData.type} vault data`)
    }

    // Use the constructor with stored vult file content
    const vault = new SecureVault(vaultData.id, vaultData.name, vaultData.vultFileContent || '', context)

    // Override constructor defaults with stored preferences from VaultData
    if (vaultData.chains && vaultData.chains.length > 0) {
      ;(vault as any)._userChains = toSupportedChains(vaultData.chains)
    }
    if (vaultData.currency) {
      ;(vault as any)._currency = vaultData.currency
    }
    if (vaultData.tokens && Object.keys(vaultData.tokens).length > 0) {
      ;(vault as any)._tokens = vaultData.tokens
    }

    // Override constructor defaults and retain the persisted revision baseline.
    vault.restorePersistedVaultData(vaultData, persisted)

    // CRITICAL: Update coreVault with stored identity fields
    vault.coreVault.publicKeys = vaultData.publicKeys
    vault.coreVault.hexChainCode = vaultData.hexChainCode
    vault.coreVault.signers = [...vaultData.signers]
    vault.coreVault.localPartyId = vaultData.localPartyId
    vault.coreVault.libType = vaultData.libType
    vault.coreVault.createdAt = vaultData.createdAt
    vault.coreVault.publicKeyMldsa = vaultData.publicKeyMldsa ?? vault.coreVault.publicKeyMldsa
    vault.coreVault.keyShareMldsa = vaultData.keyShareMldsa ?? vault.coreVault.keyShareMldsa

    return vault
  }
}
