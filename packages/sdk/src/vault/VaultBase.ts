// Core functions (functional dispatch) - Direct imports from core
import { fromBinary } from '@bufbuild/protobuf'
import { sha256 } from '@noble/hashes/sha2.js'
import { getMaxValue } from '@vultisig/core-chain/amount/getMaxValue'
import { toChainAmount } from '@vultisig/core-chain/amount/toChainAmount'
import { banxaSupportedChains, getBanxaBuyUrl } from '@vultisig/core-chain/banxa'
import { Chain, EvmChain } from '@vultisig/core-chain/Chain'
import { getChainKind } from '@vultisig/core-chain/ChainKind'
import type { TonWalletVersion } from '@vultisig/core-chain/chains/ton/wallet'
import { AccountCoin } from '@vultisig/core-chain/coin/AccountCoin'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { Coin } from '@vultisig/core-chain/coin/Coin'
import { getCoinValue } from '@vultisig/core-chain/coin/utils/getCoinValue'
import { isFeeCoin } from '@vultisig/core-chain/coin/utils/isFeeCoin'
import { signatureAlgorithms } from '@vultisig/core-chain/signing/SignatureAlgorithm'
import { jupiterNativeSolInputReserveLamports } from '@vultisig/core-chain/swap/general/jupiter/config'
import { getSwapDestinationAddress } from '@vultisig/core-chain/swap/keysign/getSwapDestinationAddress'
import { getNativeSwapMinAmountIn } from '@vultisig/core-chain/swap/native/minimum/getNativeSwapMinAmountIn'
import { getNativeSwapDecimals } from '@vultisig/core-chain/swap/native/utils/getNativeSwapDecimals'
import { nativeSwapAmountToCoinBaseUnit } from '@vultisig/core-chain/swap/native/utils/nativeSwapAmountToCoinBaseUnit'
import { getSwapQuoteProviderExcludeName, providerPreferenceOrder } from '@vultisig/core-chain/swap/quote/findSwapQuote'
import { SwapError, SwapErrorCode } from '@vultisig/core-chain/swap/SwapError'
import { getEvmRouterDepositFee } from '@vultisig/core-chain/tx/fee/evm/getEvmRouterDepositFee'
import { getTxStatus as coreTxStatus } from '@vultisig/core-chain/tx/status'
import type { TxStatusResult } from '@vultisig/core-chain/tx/status/resolver'
import { withEvmChecksumHint } from '@vultisig/core-chain/utils/getEvmChecksumMismatchHint'
import { isValidRecipient } from '@vultisig/core-chain/utils/isValidRecipient'
import { vaultConfig } from '@vultisig/core-config'
import { hasServer } from '@vultisig/core-mpc/devices/localPartyId'
import { FeeSettings } from '@vultisig/core-mpc/keysign/chainSpecific/FeeSettings'
import { fromCommVault } from '@vultisig/core-mpc/types/utils/commVault'
import { KeysignPayload } from '@vultisig/core-mpc/types/vultisig/keysign/v1/keysign_message_pb'
import { VaultSchema } from '@vultisig/core-mpc/types/vultisig/vault/v1/vault_pb'
import { vaultContainerFromString } from '@vultisig/core-mpc/vault/utils/vaultContainerFromString'
import { Vault as CoreVault } from '@vultisig/core-mpc/vault/Vault'
import { isOneOf } from '@vultisig/lib-utils/array/isOneOf'
import { decryptVaultBackupWithPassword } from '@vultisig/lib-utils/encryption/vaultBackup/decryptVaultBackupWithPassword'
import { fromBase64 } from '@vultisig/lib-utils/fromBase64'

import { DEFAULT_CHAINS } from '../constants'
// SDK utilities
import type { VaultContext } from '../context/SdkContext'
import { UniversalEventEmitter } from '../events/EventEmitter'
import type { VaultEvents } from '../events/types'
import { CacheScope, CacheService } from '../services/CacheService'
import { DiscountTierService } from '../services/DiscountTierService'
import { FiatValueService } from '../services/FiatValueService'
import type { PasswordCacheService } from '../services/PasswordCacheService'
import type { Storage } from '../storage/types'
// Import prep helpers from per-file paths, not the `tools/prep` barrel: the
// barrel pulls in cosmos.ts → buildCosmosPayload → @vultisig/core-chain THORChain
// modules at module-load time, which breaks vitest setups that mock chainFeeCoin.
import { computeMaxSendFromBalance } from '../tools/prep/maxSend'
import type { PrepareRawEvmTxFromKeysParams } from '../tools/prep/rawEvm'
import { vaultDataToIdentity } from '../tools/prep/types'
import { pollTxStatusUntilFinal } from '../tx'
// Types
import {
  AddressFailure,
  Balance,
  BalancesWithPricesResult,
  CompoundSwapResult,
  ContractCallResult,
  CosmosSigningOptions,
  FiatCurrency,
  FiatValuesResult,
  GasInfoForChain,
  MaxSendAmount,
  MessageSignature,
  Portfolio,
  SendFeeEstimate,
  SendResult,
  SignAminoInput,
  Signature,
  SignBytesOptions,
  SignDirectInput,
  SigningMode,
  SigningPayload,
  Token,
  TotalValueDetailedResult,
  Value,
  VaultData,
} from '../types'
import type { ContractCallTxParams } from '../types/contractCall'
import type { TransactionSimulationResult, TransactionValidationResult } from '../types/security'
import type { DiscoveredToken, TokenInfo } from '../types/tokens'
import { computePersonalSignHash } from '../utils/eip191'
import { createVaultBackup } from '../utils/export'
import { normalizeAccountCoin } from '../utils/normalizeCoinInput'
// Vault services
import { AddressService, type GetAddressOptions } from './services/AddressService'
import { BalanceService } from './services/BalanceService'
import { BroadcastService } from './services/BroadcastService'
import { GasEstimationService } from './services/GasEstimationService'
import { PreferencesService } from './services/PreferencesService'
import { RawBroadcastService } from './services/RawBroadcastService'
import { SecurityService } from './services/SecurityService'
import { SwapService } from './services/SwapService'
import { TokenDiscoveryService } from './services/TokenDiscoveryService'
import { TransactionBuilder } from './services/TransactionBuilder'
// Swap types
import type { SwapPrepareResult, SwapQuoteBase, SwapQuoteParams, SwapQuoteResult, SwapTxParams } from './swap-types'
import { type ResolvedTokenInfo, resolveTokenRef, resolveTokenRefId } from './tokenRef'
import { canonicalizeVaultData } from './utils/canonicalizeVaultData'
import {
  decodeVaultBackup,
  hasPlaintextKeyShares,
  sealPlaintextKeyShares,
  withoutPlaintextKeyShares,
  withRecordKeyShares,
} from './utils/plaintextKeyShares'
import { toSupportedChains } from './utils/toSupportedChains'
import { VaultConflictError, VaultError, VaultErrorCode } from './VaultError'
import { VaultConfig } from './VaultServices'

export type VaultSaveOptions = {
  /**
   * Reject stale records by default. `merge-metadata` retries only when the
   * local and persisted edits touch different top-level mutable fields.
   */
  conflictStrategy?: 'reject' | 'merge-metadata'
}

// ===== Vault-name / export-filename safety policy (single source of truth) =====
//
// A vault's name and localPartyId are interpolated into the export filename (see
// export()). Two independently-unsafe things must never reach a filename component:
//   - path separators ("/" or "\"), which would split the component across directories
//   - control characters (C0/DEL/C1); C1 U+009B (CSI) is a terminal escape introducer
//
// rename() (validateVaultName) and export() (encodeFilenameComponent) BOTH derive
// their rules from these two regexes — one policy, two dispositions. rename() refuses
// an unsafe name; export() cannot, so it encodes. Keep the regexes here the only
// definition so the reject path and the encode path can never drift apart.
const PATH_SEPARATOR_RE = /[/\\]/
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f\u0080-\u009f]/

/**
 * Encode one filename component so it stays a single safe path segment.
 *
 * Mirrors the rename-time name policy (PATH_SEPARATOR_RE, CONTROL_CHAR_RE) but
 * ENCODES rather than rejects: rename() is the going-forward chokepoint, yet a vault
 * imported — or created via a path that ran no name validation — may already carry an
 * unsafe name or localPartyId. Refusing to export such a vault would strand a
 * legitimate user behind their own backup file, so we replace the unsafe bytes with
 * "_" instead. The result is always a single component that cannot escape the target
 * directory, while staying recognizable enough for a human to identify the vault.
 */
function encodeFilenameComponent(component: string): string {
  const encoded = component
    .replace(new RegExp(PATH_SEPARATOR_RE.source, 'g'), '_')
    .replace(new RegExp(CONTROL_CHAR_RE.source, 'g'), '_')
    // A component of "." or ".." (or any leading dot-run) is a traversal / hidden-file
    // hazard once used as a filename; neutralize only the leading dots ("a..b" is fine).
    .replace(/^\.+/, '_')
  return encoded.length > 0 ? encoded : '_'
}

const MERGEABLE_VAULT_FIELDS = [
  'name',
  'isBackedUp',
  'order',
  'folderId',
  'currency',
  'chains',
  'tokens',
  'lastValueUpdate',
] as const satisfies readonly (keyof VaultData)[]

const storageWriteQueues = new WeakMap<Storage, Map<string, Promise<void>>>()

function cloneValue<T>(value: T): T {
  if (value === undefined) return value
  return JSON.parse(JSON.stringify(value)) as T
}

function cloneVaultData(vaultData: VaultData): VaultData {
  return cloneValue(vaultData)
}

function valuesEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function getVaultRevision(vaultData: VaultData): number {
  const revision = vaultData.revision ?? 0
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new VaultError(VaultErrorCode.InvalidVault, `Vault ${vaultData.id} has an invalid storage revision`)
  }
  return revision
}

async function withStorageWriteLock<T>(storage: Storage, key: string, operation: () => Promise<T>): Promise<T> {
  let queues = storageWriteQueues.get(storage)
  if (!queues) {
    queues = new Map()
    storageWriteQueues.set(storage, queues)
  }

  const previous = queues.get(key) ?? Promise.resolve()
  const result = previous.then(operation, operation)
  const settled = result.then(
    () => undefined,
    () => undefined
  )
  queues.set(key, settled)

  void settled.finally(() => {
    if (queues?.get(key) === settled) {
      queues.delete(key)
    }
  })

  return result
}

/**
 * VaultBase - Abstract base class for all vault types
 *
 * Provides shared functionality for:
 * - Address derivation and caching
 * - Balance fetching and token management
 * - Transaction preparation and broadcasting
 * - Preferences (chains, currency, tokens)
 * - Fiat value calculations and portfolio
 * - Password management and caching
 *
 * Subclasses must implement:
 * - sign() - Signing implementation specific to vault type
 * - availableSigningModes - Modes supported by this vault type
 * - threshold - Signing threshold for this vault type
 * - ensureKeySharesLoaded() - Key loading logic (encryption handling)
 */
type GetSendFeeCoinInput = {
  coin: AccountCoin
  tonGasless?: boolean
}

/**
 * The coin a send's fee is charged in: the chain's native fee coin, or the
 * jetton itself for a gasless TON jetton send, whose fee is the relay's
 * commission.
 */
const getSendFeeCoin = ({ coin, tonGasless }: GetSendFeeCoinInput): Coin =>
  coin.chain === Chain.Ton && !isFeeCoin(coin) && tonGasless === true ? coin : chainFeeCoin[coin.chain]

export abstract class VaultBase extends UniversalEventEmitter<VaultEvents> {
  // Essential services
  protected cacheService: CacheService
  protected fiatValueService: FiatValueService
  protected passwordCache: PasswordCacheService

  // Extracted services
  protected addressService: AddressService
  protected transactionBuilder: TransactionBuilder
  protected balanceService: BalanceService
  protected gasEstimationService: GasEstimationService
  protected broadcastService: BroadcastService
  protected rawBroadcastService: RawBroadcastService
  protected preferencesService: PreferencesService
  protected swapService: SwapService
  protected discountTierService: DiscountTierService
  protected tokenDiscoveryService: TokenDiscoveryService
  protected securityService: SecurityService

  // Runtime state (persisted via storage)
  protected _userChains: Chain[] = []
  protected _currency: string = 'usd'
  protected _tokens: Record<string, Token[]> = {}

  // Storage for persistence (required)
  protected storage: Storage

  // WASM provider for wallet operations
  protected wasmProvider: VaultContext['wasmProvider']

  // Vault configuration for password callback
  protected config?: VaultConfig

  // Vault data and core vault
  protected vaultData: VaultData // Single source of truth
  protected coreVault: CoreVault // Built from vaultData
  private persistedVaultData!: VaultData
  private hasPersistedRecord = false
  private saveQueue: Promise<void> = Promise.resolve()
  /** Incremented by every lock(), so a ceremony can tell whether the vault was locked while it ran. */
  protected lockEpoch = 0

  /**
   * Protected constructor - use subclass factory methods instead.
   * @internal
   */
  protected constructor(
    vaultId: string,
    name: string,
    vultFileContent: string,
    context: VaultContext,
    parsedVaultData?: CoreVault
  ) {
    // Initialize EventEmitter
    super()

    // Use context-provided dependencies
    this.storage = context.storage
    this.passwordCache = context.passwordCache
    this.wasmProvider = context.wasmProvider

    // Build VaultConfig from context
    this.config = {
      defaultChains: context.config.defaultChains,
      defaultCurrency: context.config.defaultCurrency,
      cacheConfig: context.config.cacheConfig,
      passwordCache: context.config.passwordCache,
      onPasswordRequired: context.config.onPasswordRequired,
    }

    // Initialize cache service with storage from context
    this.cacheService = new CacheService(this.storage, vaultId, this.config.cacheConfig)

    // Parse vault container (synchronous) - or use provided parsed data
    let container: { isEncrypted: boolean; vault: string }
    let parsedVault: CoreVault

    if (parsedVaultData) {
      // Use pre-parsed vault data (for createFastVault with encrypted content)
      // This avoids trying to parse encrypted vault protobuf synchronously
      parsedVault = parsedVaultData

      // Determine if encrypted by checking the vault file content
      // If vultFileContent is provided, parse it to check encryption status
      if (vultFileContent && vultFileContent.trim()) {
        container = vaultContainerFromString(vultFileContent.trim())
      } else {
        // No vault file content - assume not encrypted (fast vault creation case)
        container = {
          isEncrypted: false,
          vault: '', // Not needed when using pre-parsed data
        }
      }
    } else {
      // Parse vault from vultFileContent string (for imports)
      try {
        container = vaultContainerFromString(vultFileContent.trim())

        // When password is provided to createVaultBackup(), the ENTIRE vault protobuf
        // (including metadata, signers, keyShares, etc.) is encrypted with AES-GCM.
        // We can only parse unencrypted vult files synchronously here.
        const vaultBase64 = container.vault

        if (container.isEncrypted) {
          // Cannot parse encrypted vault synchronously - need async decryption
          // This should not happen if parsedVaultData is properly provided
          throw new Error('Cannot parse encrypted vault synchronously. Use parsedVaultData parameter.')
        }

        // Parse unencrypted vault protobuf
        const vaultBinary = fromBase64(vaultBase64)
        const vaultProtobuf = fromBinary(VaultSchema, vaultBinary)
        parsedVault = fromCommVault(vaultProtobuf)
      } catch {
        // If parsing fails, create a minimal vault with just the name
        // This allows tests and edge cases to work with invalid vult content
        container = { isEncrypted: false, vault: '' }
        parsedVault = {
          name: name || 'Unknown Vault',
          publicKeys: { ecdsa: '', eddsa: '' },
          signers: ['local-party-1'],
          hexChainCode: '',
          localPartyId: 'local-party-1',
          createdAt: Date.now(),
          libType: 'GG20',
          isBackedUp: false,
          order: 0,
          keyShares: { ecdsa: '', eddsa: '' },
        }
      }
    }

    // Build CoreVault (without keyShares for now - lazy loaded)
    this.coreVault = {
      name: name || parsedVault.name,
      publicKeys: parsedVault.publicKeys,
      signers: parsedVault.signers,
      hexChainCode: parsedVault.hexChainCode,
      localPartyId: parsedVault.localPartyId,
      createdAt: parsedVault.createdAt || Date.now(),
      libType: parsedVault.libType,
      isBackedUp: parsedVault.isBackedUp ?? true,
      order: parsedVault.order ?? 0,
      keyShares:
        parsedVaultData?.keyShares?.ecdsa && parsedVaultData?.keyShares?.eddsa
          ? parsedVaultData.keyShares
          : { ecdsa: '', eddsa: '' }, // Lazy-loaded from vaultFileContent if not provided
      folderId: parsedVault.folderId,
      chainPublicKeys: parsedVault.chainPublicKeys,
      chainKeyShares: parsedVault.chainKeyShares,
      publicKeyMldsa: parsedVault.publicKeyMldsa,
      keyShareMldsa: parsedVault.keyShareMldsa,
    }

    // Determine vault type
    const vaultType = hasServer(this.coreVault.signers) ? 'fast' : 'secure'

    // Build VaultData
    this.vaultData = withoutPlaintextKeyShares({
      // Identity (readonly fields)
      publicKeys: this.coreVault.publicKeys,
      hexChainCode: this.coreVault.hexChainCode,
      signers: this.coreVault.signers,
      localPartyId: this.coreVault.localPartyId,
      createdAt: this.coreVault.createdAt ?? Date.now(),
      libType: this.coreVault.libType,

      // Metadata
      id: vaultId,
      name: this.coreVault.name,
      isEncrypted: container.isEncrypted,
      type: vaultType,
      isBackedUp: this.coreVault.isBackedUp,
      order: this.coreVault.order,
      folderId: this.coreVault.folderId,
      lastModified: Date.now(),

      // Chain-specific keys (for seedphrase imports)
      chainPublicKeys: this.coreVault.chainPublicKeys,
      chainKeyShares: this.coreVault.chainKeyShares,

      // ML-DSA-44 post-quantum keys
      publicKeyMldsa: this.coreVault.publicKeyMldsa,
      keyShareMldsa: this.coreVault.keyShareMldsa,

      // User Preferences
      currency: this.config?.defaultCurrency?.toLowerCase() || 'usd',
      chains: this.config?.defaultChains?.map(c => c.toString()) || [],
      tokens: {},

      // Vault file
      vultFileContent: vultFileContent.trim(),
    })
    this.persistedVaultData = cloneVaultData(this.vaultData)

    // Initialize runtime state
    this._userChains =
      this.vaultData.chains.length > 0
        ? toSupportedChains(this.vaultData.chains)
        : (this.config?.defaultChains ?? DEFAULT_CHAINS)
    this._currency = this.vaultData.currency
    this._tokens = this.vaultData.tokens

    // Initialize fiat value service (now with portfolio support)
    this.fiatValueService = new FiatValueService(
      this.cacheService,
      () => this._currency as FiatCurrency,
      () => this._tokens,
      () => this._userChains,
      (chain, tokenId) => this.balance(chain, tokenId)
    )

    // Initialize extracted services (pass wasmProvider to those that need WASM)
    this.addressService = new AddressService(this.coreVault, this.cacheService, this.wasmProvider)
    this.transactionBuilder = new TransactionBuilder(this.coreVault, this.wasmProvider)
    this.balanceService = new BalanceService(
      this.cacheService,
      data => this.emit('balanceUpdated', data),
      error => this.emit('error', error),
      chain => this.address(chain),
      chain => this.getTokens(chain),
      () => this._tokens,
      tokens => {
        this._tokens = tokens
      },
      () => this.save(),
      data => this.emit('tokenAdded', data),
      data => this.emit('tokenRemoved', data)
    )
    this.gasEstimationService = new GasEstimationService(
      this.coreVault,
      chain => this.address(chain),
      this.wasmProvider
    )
    this.broadcastService = new BroadcastService(
      keysignPayload => this.extractMessageHashes(keysignPayload),
      this.wasmProvider
    )
    this.rawBroadcastService = new RawBroadcastService()
    this.preferencesService = new PreferencesService(
      this.cacheService,
      () => this._userChains,
      chains => {
        this._userChains = chains
      },
      () => this._currency,
      currency => {
        this._currency = currency
      },
      async chains => {
        await this.addresses(chains)
      },
      chains => this.addressService.getUnderivableChains(chains),
      () => this.save(),
      data => this.emit('chainAdded', data),
      data => this.emit('chainRemoved', data)
    )
    this.discountTierService = new DiscountTierService(this.cacheService, () => this.address(Chain.Ethereum))
    this.swapService = new SwapService(
      this.coreVault,
      chain => this.address(chain),
      (event, data) => this.emit(event, data),
      this.wasmProvider,
      this.fiatValueService,
      this.discountTierService
    )
    this.tokenDiscoveryService = new TokenDiscoveryService(
      chain => this.address(chain),
      chain => this.getTokens(chain)
    )
    this.securityService = new SecurityService(this.wasmProvider)

    // Setup event-driven cache invalidation
    this.setupCacheInvalidation()
  }

  // ===== ABSTRACT METHODS (MUST BE IMPLEMENTED BY SUBCLASSES) =====

  /**
   * Sign a transaction using the vault's signing mode(s)
   * Implementation differs between fast and secure vaults
   *
   * @param payload - Transaction payload to sign
   * @param options - Optional parameters including abort signal
   */
  abstract sign(payload: SigningPayload, options?: { signal?: AbortSignal }): Promise<Signature>

  /**
   * Sign arbitrary pre-hashed bytes
   *
   * This method is for advanced use cases where you need to sign raw bytes
   * without a chain-specific transaction context. The input data should already
   * be hashed (e.g., a 32-byte hash for ECDSA, 64-byte message for EdDSA).
   *
   * The chain parameter determines:
   * - Signature algorithm (ECDSA for EVM/UTXO chains, EdDSA for Solana/Sui)
   * - Derivation path (chain-specific BIP-44 path)
   *
   * Implementation differs between fast and secure vaults.
   *
   * @param options - Signing options (data and chain)
   * @param signingOptions - Optional parameters including abort signal
   * @returns Signature from vault coordination
   */
  abstract signBytes(options: SignBytesOptions, signingOptions?: { signal?: AbortSignal }): Promise<Signature>

  /**
   * Get available signing modes for this vault type
   * - Fast vaults: ['fast']
   * - Secure vaults: ['relay', 'local'] (depending on services)
   */
  abstract get availableSigningModes(): SigningMode[]

  /**
   * Get signing threshold for this vault type
   * - Fast vaults: 2 (2-of-2 MPC)
   * - Secure vaults: (n+1)/2
   */
  abstract get threshold(): number

  /**
   * Ensure keyShares are loaded into memory
   * Implementation differs based on encryption handling:
   * - Fast vaults: Always encrypted, always decrypt
   * - Secure vaults: Check isEncrypted, decrypt if needed
   */
  protected abstract ensureKeySharesLoaded(): Promise<void>

  // ===== PRIVATE METHODS =====

  /**
   * Setup event-driven cache invalidation
   * Automatically invalidates relevant caches when vault state changes
   */
  private setupCacheInvalidation(): void {
    // When tokens are added/removed, invalidate balances for that chain
    this.on('tokenAdded', async ({ chain }) => {
      await this.cacheService.invalidateByPrefix(`${CacheScope.BALANCE}:${chain.toLowerCase()}`)
    })

    this.on('tokenRemoved', async ({ chain }) => {
      await this.cacheService.invalidateByPrefix(`${CacheScope.BALANCE}:${chain.toLowerCase()}`)
    })
  }

  /**
   * Validate vault name
   */
  private validateVaultName(name: string): {
    isValid: boolean
    errors?: string[]
  } {
    const errors: string[] = []

    if (!name || name.trim().length === 0) {
      errors.push('Vault name cannot be empty')
    }

    if (name.length < 2) {
      errors.push('Vault name must be at least 2 characters long')
    }

    if (name.length > vaultConfig.maxNameLength) {
      errors.push(`Vault name cannot exceed ${vaultConfig.maxNameLength} characters`)
    }

    // Only reject what is actually unsafe. The name is interpolated into the export
    // filename (see export()), so path separators and control characters are out —
    // but the previous alphanumeric allowlist also rejected the `#` in ecosystem-created
    // names like "Vultisig Cluster #1". Creation and import run no name validation at all,
    // so they already accept such names; rename was the sole validator, which made it a
    // one-way door: rename away from such a name, and you could never rename back.
    // The two regexes below are the shared policy that export() also enforces (by
    // encoding rather than rejecting) — see encodeFilenameComponent.
    if (PATH_SEPARATOR_RE.test(name)) {
      errors.push('Vault name cannot contain path separators')
    }

    // C0 + DEL + C1: C1 (U+0080-U+009F) includes CSI (U+009B), which a terminal can treat
    // as an escape introducer when the name is echoed, so deny the whole range too.
    if (CONTROL_CHAR_RE.test(name)) {
      errors.push('Vault name cannot contain control characters')
    }

    return {
      isValid: errors.length === 0,
      errors: errors.length > 0 ? errors : undefined,
    }
  }

  /**
   * Check if this vault is encrypted and requires a password
   * Uses VaultData.isEncrypted as the source of truth
   */
  protected isVaultEncrypted(): boolean {
    return this.vaultData.isEncrypted
  }

  // ===== PROTECTED METHODS (FOR SUBCLASSES) =====

  /**
   * Resolve password from cache or prompt callback
   *
   * IMPORTANT: Always returns a string (not optional).
   * Callers should check `this.vaultData.isEncrypted` before calling
   * if password is conditionally needed.
   *
   * @throws {VaultError} If password required but unavailable
   */
  protected async resolvePassword(): Promise<string> {
    // Check password cache first
    const cached = this.passwordCache.get(this.id)
    if (cached) {
      return cached
    }

    // Request password from user callback
    if (!this.config?.onPasswordRequired) {
      throw new VaultError(
        VaultErrorCode.InvalidConfig,
        'Password required but no callback provided. ' +
          'Set VaultConfig.onPasswordRequired to handle password requests.'
      )
    }

    let password: string
    try {
      password = await this.config.onPasswordRequired(this.id, this.name)
    } catch (error) {
      throw new VaultError(
        VaultErrorCode.InvalidConfig,
        `Failed to get password for vault "${this.name}": ${error instanceof Error ? error.message : String(error)}`
      )
    }

    if (!password) {
      throw new VaultError(VaultErrorCode.InvalidConfig, 'Password required but callback returned empty value')
    }

    // Cache for future use
    this.passwordCache.set(this.id, password)

    return password
  }

  // ===== PUBLIC GETTERS =====

  /** Unique vault identifier (ECDSA public key). */
  get id(): string {
    return this.vaultData.id
  }

  /** Raw vault data object. */
  get data(): VaultData {
    return this.vaultData
  }

  /** Vault display name. */
  get name(): string {
    return this.vaultData.name
  }

  /** Vault public keys for ECDSA and EdDSA signing. */
  get publicKeys(): Readonly<{ ecdsa: string; eddsa: string }> {
    return this.vaultData.publicKeys
  }

  /** Vault chain code in hexadecimal format. */
  get hexChainCode(): string {
    return this.vaultData.hexChainCode
  }

  /** ML-DSA-44 post-quantum public key (undefined if vault was created without MLDSA support). */
  get publicKeyMldsa(): string | undefined {
    return this.vaultData.publicKeyMldsa
  }

  /** List of signers participating in this vault's MPC. */
  get signers(): Array<{ id: string; publicKey: string; name: string }> {
    return this.vaultData.signers.map((signerId, index) => ({
      id: signerId,
      publicKey: this.vaultData.publicKeys.ecdsa, // All signers share the same public key in TSS
      name: `Signer ${index + 1}`,
    }))
  }

  /** This device's party ID in the MPC protocol. */
  get localPartyId(): string {
    return this.vaultData.localPartyId
  }

  /** Vault creation timestamp (Unix milliseconds). */
  get createdAt(): number {
    return this.vaultData.createdAt
  }

  /** MPC library type (GG20 or DKLS). */
  get libType(): string {
    return this.vaultData.libType
  }

  /** Whether the vault is password-protected. */
  get isEncrypted(): boolean {
    return this.vaultData.isEncrypted
  }

  /** Vault type: 'fast' (2-of-2 with server) or 'secure' (multi-device). */
  get type(): 'fast' | 'secure' {
    return this.vaultData.type
  }

  /** Whether the vault has been backed up. */
  get isBackedUp(): boolean {
    return this.vaultData.isBackedUp
  }

  /** Vault display order. */
  get order(): number {
    return this.vaultData.order
  }

  /** Folder ID if vault is organized in a folder. */
  get folderId(): string | undefined {
    return this.vaultData.folderId
  }

  /** Last modification timestamp (Unix milliseconds). */
  get lastModified(): number {
    return this.vaultData.lastModified
  }

  /** Monotonic persisted record revision. Legacy records start at revision 0. */
  get revision(): number {
    return getVaultRevision(this.vaultData)
  }

  /** Total number of signers in this vault. */
  get totalSigners(): number {
    return this.vaultData.signers.length
  }

  /** Vault's preferred fiat currency (e.g., 'usd', 'eur'). */
  get currency(): string {
    return this._currency
  }

  /** Custom tokens added to this vault, grouped by chain. */
  get tokens(): Record<string, Token[]> {
    return this._tokens
  }

  /** Active blockchain chains for this vault. */
  get chains(): Chain[] {
    return this._userChains
  }

  /** Vault cryptographic keys. */
  get keys(): {
    ecdsa: string
    eddsa: string
    hexChainCode: string
    hexEncryptionKey: string
  } {
    return {
      ecdsa: this.vaultData.publicKeys.ecdsa,
      eddsa: this.vaultData.publicKeys.eddsa,
      hexChainCode: this.vaultData.hexChainCode,
      hexEncryptionKey: '', // Not used in current implementation
    }
  }

  // ===== VAULT MANAGEMENT =====

  /**
   * Load preferences from storage
   */
  async loadPreferences(): Promise<void> {
    // Load vault data
    const loadedVaultData = await this.storage.get<VaultData>(`vault:${this.vaultData.id}`)
    if (loadedVaultData) {
      this.restorePersistedVaultData(loadedVaultData)

      // Update runtime state
      this._currency = loadedVaultData.currency
      this._userChains = toSupportedChains(loadedVaultData.chains)
      this._tokens = loadedVaultData.tokens

      // Sync CoreVault with VaultData
      this.coreVault.name = loadedVaultData.name
      this.coreVault.isBackedUp = loadedVaultData.isBackedUp
      this.coreVault.order = loadedVaultData.order
    }

    // Initialize cache service (load persistent cache from storage)
    await this.cacheService.init()
  }

  /**
   * Save this vault to storage
   * Syncs runtime state to VaultData and persists with optimistic concurrency.
   *
   * Stale saves reject with VaultConflictError. Callers that intentionally
   * edited a different top-level mutable field can retry with
   * `{ conflictStrategy: 'merge-metadata' }`.
   */
  async save(options: VaultSaveOptions = {}): Promise<void> {
    const localData = this.snapshotVaultData()
    return this.enqueueWrite(key => this.saveUnlocked(key, localData, options))
  }

  private enqueueWrite(write: (key: string) => Promise<void>): Promise<void> {
    const key = `vault:${this.vaultData.id}`
    const operation = () => withStorageWriteLock(this.storage, key, () => write(key))
    const result = this.saveQueue.then(operation, operation)
    this.saveQueue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  /**
   * Save this vault as a pending vault (for two-step creation flow).
   * Persists to storage under the `pending:` prefix so it survives process restarts.
   * The vault will be moved to regular storage after email verification.
   */
  async savePending(): Promise<void> {
    // Sync runtime state to vaultData
    const mutableData = this.vaultData as any
    mutableData.currency = this._currency
    mutableData.chains = this._userChains.map(c => c.toString())
    mutableData.tokens = this._tokens
    mutableData.lastModified = Date.now()

    // Persist under pending: prefix
    await this.storage.set(`pending:${this.vaultData.id}`, this.vaultData)
  }

  /**
   * Rename vault
   */
  async rename(newName: string): Promise<void> {
    // Validate new name
    const validationResult = this.validateVaultName(newName)
    if (!validationResult.isValid) {
      throw new VaultError(VaultErrorCode.InvalidConfig, validationResult.errors?.[0] || 'Invalid vault name')
    }

    const oldName = this.vaultData.name

    // Update VaultData (bypass readonly with type assertion)
    ;(this.vaultData as any).name = newName

    // Keep CoreVault in sync
    this.coreVault.name = newName

    // Persist changes
    await this.save()

    // Emit renamed event
    this.emit('renamed', { oldName, newName })
  }

  /**
   * Export vault backup
   */
  async export(password?: string): Promise<{ filename: string; data: string }> {
    // Ensure keyShares are loaded from vault file before exporting
    // This is critical: keyShares are lazy-loaded and will be empty if not loaded
    await this.ensureKeySharesLoaded()

    const totalSigners = this.vaultData.signers.length
    const localPartyIndex = this.vaultData.signers.indexOf(this.vaultData.localPartyId) + 1

    // Format: {vaultName}-{localPartyId}-share{index}of{total}.vult
    //
    // Encode name and localPartyId rather than trusting them: rename() enforces the
    // name policy going forward, but a vault imported — or created via a path that ran
    // no validation — may already carry an unsafe name or localPartyId (path separators,
    // control chars, a bare ".."). Refusing to export such a vault would strand the user
    // behind their own backup, so we encode to a safe single path component (same policy
    // as rename, see encodeFilenameComponent) instead of throwing.
    const safeName = encodeFilenameComponent(this.vaultData.name)
    const safeLocalPartyId = encodeFilenameComponent(this.vaultData.localPartyId)
    const filename = `${safeName}-${safeLocalPartyId}-share${localPartyIndex}of${totalSigners}.vult`

    // Generate base64-encoded backup (possibly encrypted)
    const data = await createVaultBackup(this.coreVault, password)

    return { filename, data }
  }

  /**
   * Delete this vault from storage
   */
  async delete(): Promise<void> {
    // Remove vault data
    await this.storage.remove(`vault:${this.vaultData.id}`)

    // Remove all cache entries for this vault
    const allKeys = await this.storage.list()
    const cacheKeys = allKeys.filter(k => k.startsWith(`cache:${this.vaultData.id}:`))
    await Promise.all(cacheKeys.map(key => this.storage.remove(key)))

    // Emit deleted event
    this.emit('deleted', { vaultId: this.vaultData.id })
  }

  /**
   * Reload vault data from storage
   */
  async load(): Promise<void> {
    const loadedVaultData = await this.storage.get<VaultData>(`vault:${this.vaultData.id}`)

    if (!loadedVaultData) {
      throw new VaultError(VaultErrorCode.InvalidVault, `Vault ${this.vaultData.id} not found in storage`)
    }

    this.restorePersistedVaultData(loadedVaultData)

    // Update runtime state
    this._currency = loadedVaultData.currency
    this._userChains = toSupportedChains(loadedVaultData.chains)
    this._tokens = loadedVaultData.tokens

    // Sync CoreVault
    this.coreVault.name = loadedVaultData.name
    this.coreVault.isBackedUp = loadedVaultData.isBackedUp
    this.coreVault.order = loadedVaultData.order

    // Initialize cache service (load persistent cache from storage)
    await this.cacheService.init()

    // Emit event
    this.emit('loaded', { vaultId: this.vaultData.id })
  }

  /**
   * Check if this vault exists in storage
   */
  async exists(): Promise<boolean> {
    const vaultData = await this.storage.get<VaultData>(`vault:${this.vaultData.id}`)
    return vaultData !== null && vaultData !== undefined
  }

  /** @internal Replaces constructor defaults with a stored or pending snapshot. */
  protected restorePersistedVaultData(vaultData: VaultData, persisted = true): void {
    const canonicalSnapshot = canonicalizeVaultData(cloneVaultData(vaultData))
    getVaultRevision(canonicalSnapshot)
    this.vaultData = canonicalSnapshot
    this.persistedVaultData = cloneVaultData(canonicalSnapshot)
    this.hasPersistedRecord = persisted
  }

  /** @internal Retains a current storage snapshot as the CAS baseline for an explicit import overwrite. */
  protected setPersistedBaseline(vaultData: VaultData): void {
    const snapshot = cloneVaultData(vaultData)
    getVaultRevision(snapshot)
    this.persistedVaultData = snapshot
    this.hasPersistedRecord = true
  }

  private async saveUnlocked(key: string, localData: VaultData, options: VaultSaveOptions): Promise<void> {
    const currentStored = await this.storage.get<VaultData>(key)
    const currentData = currentStored ? cloneVaultData(currentStored) : null
    const expectedRevision = this.hasPersistedRecord ? getVaultRevision(this.persistedVaultData) : null
    const actualRevision = currentData ? getVaultRevision(currentData) : null

    let nextData = localData
    if (expectedRevision !== actualRevision) {
      if (options.conflictStrategy !== 'merge-metadata' || !this.hasPersistedRecord || !currentData) {
        throw new VaultConflictError(this.vaultData.id, expectedRevision, actualRevision)
      }
      nextData = this.mergeMetadata(
        this.persistedVaultData,
        localData,
        currentData,
        getVaultRevision(this.persistedVaultData),
        getVaultRevision(currentData)
      )
    }

    const password = this.passwordCache.get(this.id)
    if (password && hasPlaintextKeyShares(nextData)) {
      nextData = (await sealPlaintextKeyShares(nextData, password)) ?? nextData
    }
    nextData.revision = (actualRevision ?? 0) + 1
    nextData.lastModified = Date.now()

    if (!(await this.writeRecord(key, currentData, nextData))) {
      const latestData = await this.storage.get<VaultData>(key)
      const latestRevision = latestData ? getVaultRevision(latestData) : null
      throw new VaultConflictError(this.vaultData.id, expectedRevision, latestRevision)
    }
    this.restorePersistedVaultData(nextData)
    this.syncRuntimeFromVaultData()
    this.emit('saved', { vaultId: this.vaultData.id })
  }

  /** Writes `next` over `current`, returning false when compare-and-set finds the record changed. */
  private async writeRecord(key: string, current: VaultData | null, next: VaultData): Promise<boolean> {
    const snapshot = cloneVaultData(next)
    if (this.storage.compareAndSet) {
      return this.storage.compareAndSet(key, current, snapshot)
    }
    // Legacy custom adapters may omit compareAndSet, so ordinary saves retain
    // the historical set fallback. Import is stricter and rejects such an
    // adapter before writing because key-share replacement must be atomic.
    await this.storage.set(key, snapshot)
    return true
  }

  /**
   * Persists the stored record with the key shares an older SDK kept in plain text moved into its
   * encrypted vault file. Runs only after the password has opened that file, and skips the write
   * when the stored record is no longer the one this instance loaded; the next unlock retries it.
   */
  private async sealStoredKeyShares(password: string): Promise<void> {
    if (!this.hasPersistedRecord || !hasPlaintextKeyShares(this.vaultData)) return

    await this.enqueueWrite(async key => {
      const current = await this.storage.get<VaultData>(key)
      if (!current || getVaultRevision(current) !== getVaultRevision(this.persistedVaultData)) return

      const sealed = await sealPlaintextKeyShares(cloneVaultData(current), password)
      if (!sealed) return
      const next: VaultData = { ...sealed, revision: getVaultRevision(current) + 1, lastModified: Date.now() }
      if (!(await this.writeRecord(key, current, next))) return

      this.persistedVaultData = cloneVaultData(next)
      this.vaultData = withoutPlaintextKeyShares({
        ...this.vaultData,
        vultFileContent: next.vultFileContent,
        publicKeyMldsa: next.publicKeyMldsa,
        chainPublicKeys: next.chainPublicKeys,
        revision: next.revision,
        lastModified: next.lastModified,
      })
    }).catch(error => this.emit('error', error as Error))
  }

  private snapshotVaultData(): VaultData {
    const snapshot = cloneVaultData(this.vaultData)
    snapshot.currency = this._currency
    snapshot.chains = this._userChains.map(chain => chain.toString())
    snapshot.tokens = cloneValue(this._tokens)
    return snapshot
  }

  private mergeMetadata(
    baseline: VaultData,
    localData: VaultData,
    currentData: VaultData,
    expectedRevision: number,
    actualRevision: number
  ): VaultData {
    const mergeableFields = new Set<keyof VaultData>(MERGEABLE_VAULT_FIELDS)
    const localNonMetadataChanges = Array.from(
      new Set([...Object.keys(baseline), ...Object.keys(localData)] as (keyof VaultData)[])
    ).filter(
      field =>
        field !== 'revision' &&
        field !== 'lastModified' &&
        !mergeableFields.has(field) &&
        !valuesEqual(baseline[field], localData[field])
    )

    const conflictingFields: string[] = [...localNonMetadataChanges.map(String)]
    const merged = cloneVaultData(currentData)

    for (const field of MERGEABLE_VAULT_FIELDS) {
      const localChanged = !valuesEqual(baseline[field], localData[field])
      const persistedChanged = !valuesEqual(baseline[field], currentData[field])

      if (localChanged && persistedChanged && !valuesEqual(localData[field], currentData[field])) {
        conflictingFields.push(field)
      } else if (localChanged) {
        ;(merged as Record<keyof VaultData, unknown>)[field] = cloneValue(localData[field])
      }
    }

    if (conflictingFields.length > 0) {
      throw new VaultConflictError(this.vaultData.id, expectedRevision, actualRevision, conflictingFields)
    }

    return merged
  }

  private syncRuntimeFromVaultData(): void {
    this._currency = this.vaultData.currency
    this._userChains = toSupportedChains(this.vaultData.chains)
    this._tokens = this.vaultData.tokens
    this.coreVault.publicKeys = this.vaultData.publicKeys
    this.coreVault.hexChainCode = this.vaultData.hexChainCode
    this.coreVault.signers = [...this.vaultData.signers]
    this.coreVault.localPartyId = this.vaultData.localPartyId
    this.coreVault.libType = this.vaultData.libType
    this.coreVault.createdAt = this.vaultData.createdAt
    this.coreVault.name = this.vaultData.name
    this.coreVault.isBackedUp = this.vaultData.isBackedUp
    this.coreVault.order = this.vaultData.order
    this.coreVault.folderId = this.vaultData.folderId
    this.coreVault.chainPublicKeys = this.vaultData.chainPublicKeys
    this.coreVault.publicKeyMldsa = this.vaultData.publicKeyMldsa
    if (!this.vaultData.isEncrypted) {
      this.coreVault.chainKeyShares = this.vaultData.chainKeyShares
      this.coreVault.keyShareMldsa = this.vaultData.keyShareMldsa
    }
  }

  /**
   * Loads every key share from the decrypted vault file into memory, plus any an older SDK kept only
   * in the stored record. With the password that opened the file, also seals those into it on disk.
   */
  protected async loadKeySharesFrom(parsedVault: CoreVault, password?: string): Promise<void> {
    const vault = withRecordKeyShares(parsedVault, this.vaultData) ?? parsedVault
    this.coreVault.keyShares = vault.keyShares
    this.coreVault.chainKeyShares = vault.chainKeyShares
    this.coreVault.keyShareMldsa = vault.keyShareMldsa
    this.coreVault.chainPublicKeys = vault.chainPublicKeys ?? this.coreVault.chainPublicKeys
    this.coreVault.publicKeyMldsa = vault.publicKeyMldsa ?? this.coreVault.publicKeyMldsa
    if (password) await this.sealStoredKeyShares(password)
  }

  /** Decodes the vault file with every key share, including any the stored record still holds in plain text. */
  protected decodeKeyMaterial(password?: string): CoreVault {
    const vault = decodeVaultBackup(this.vaultData.vultFileContent, password)
    return withRecordKeyShares(vault, this.vaultData) ?? vault
  }

  // ===== PASSWORD MANAGEMENT =====

  /**
   * Lock this vault: drop the cached password and every key share held in memory.
   */
  public lock(): void {
    if (!this.isVaultEncrypted()) {
      return // Cannot lock unencrypted vault
    }
    this.passwordCache.delete(this.id)
    this.lockEpoch++
    this.coreVault.keyShares = { ecdsa: '', eddsa: '' }
    this.coreVault.keyShareMldsa = undefined
    this.coreVault.chainKeyShares = undefined
  }

  /**
   * Unlock this vault by verifying the password against the vault file and caching it.
   * A wrong password throws and leaves any previously cached password in place.
   */
  public async unlock(password: string): Promise<void> {
    if (!this.isVaultEncrypted()) {
      throw new VaultError(VaultErrorCode.InvalidConfig, 'Cannot unlock unencrypted vault')
    }

    const previousPassword = this.passwordCache.get(this.id)
    const previousTTL = this.passwordCache.getRemainingTTL(this.id)

    try {
      if (this.hasKeySharesLoaded()) {
        // ensureKeySharesLoaded() short-circuits once shares are in memory and would not check the password
        this.verifyPassword(password)
        this.passwordCache.set(this.id, password)
        await this.sealStoredKeyShares(password)
      } else {
        // Cached first so ensureKeySharesLoaded() decrypts with it, which verifies it and loads the shares in one pass
        this.passwordCache.set(this.id, password)
        await this.ensureKeySharesLoaded()
      }
    } catch (error) {
      if (previousPassword) {
        this.passwordCache.set(this.id, previousPassword, previousTTL)
      } else {
        this.passwordCache.delete(this.id)
      }
      throw new VaultError(
        VaultErrorCode.InvalidConfig,
        `Failed to unlock vault: ${error instanceof Error ? error.message : String(error)}`,
        error as Error
      )
    }
  }

  private hasKeySharesLoaded(): boolean {
    return !!this.coreVault.keyShares.ecdsa && !!this.coreVault.keyShares.eddsa
  }

  /**
   * Throws unless the password decrypts the stored vault file.
   * A vault file stored unencrypted has nothing to check the password against.
   */
  private verifyPassword(password: string): void {
    const content = this.vaultData.vultFileContent?.trim()
    if (!content) {
      throw new VaultError(VaultErrorCode.InvalidVault, 'Vault file content is empty. Cannot verify password.')
    }

    const container = vaultContainerFromString(content)
    if (container.isEncrypted) {
      decryptVaultBackupWithPassword(password, fromBase64(container.vault))
    }
  }

  /**
   * Check if vault is unlocked (password cached or keyShares loaded)
   */
  public isUnlocked(): boolean {
    if (!this.isVaultEncrypted()) {
      return true // Unencrypted vaults are always unlocked
    }
    // Check if keyShares are loaded OR password is cached
    return (!!this.coreVault.keyShares.ecdsa && !!this.coreVault.keyShares.eddsa) || this.passwordCache.has(this.id)
  }

  /**
   * Get remaining time before password cache expires
   */
  public getUnlockTimeRemaining(): number | undefined {
    if (!this.isVaultEncrypted()) {
      return undefined // Unencrypted vaults don't have unlock time
    }
    return this.passwordCache.getRemainingTTL(this.id)
  }

  // ===== ADDRESS METHODS =====

  /**
   * Get address for specified chain.
   *
   * For TON, `options.tonWalletVersion` previews one contract's address without
   * changing which account the vault acts on; see {@link setTonWalletVersion}.
   */
  async address(chain: Chain, options?: GetAddressOptions): Promise<string> {
    return this.addressService.getAddress(chain, options)
  }

  /** The TON wallet contract this vault acts on. V4R2 unless {@link setTonWalletVersion} chose W5. */
  get tonWalletVersion(): TonWalletVersion {
    return this.addressService.getTonWalletVersion()
  }

  /**
   * Select which of the key's two TON accounts this vault acts on.
   *
   * W5 (`'v5r1'`) is a different address from V4R2 with its own balance, so the
   * choice has to be made once and honoured everywhere: after this call every
   * un-versioned address lookup — `address`, `send`, balances, swaps, fee
   * estimation, token discovery — resolves to the selected account. Balance
   * caches are dropped because they belong to the previous account.
   *
   * The selection lives on this vault instance; persist the user's choice and
   * re-apply it after loading the vault.
   */
  async setTonWalletVersion(tonWalletVersion: TonWalletVersion): Promise<void> {
    if (tonWalletVersion === this.addressService.getTonWalletVersion()) {
      return
    }

    this.addressService.setTonWalletVersion(tonWalletVersion)
    await this.balanceService.onAccountChanged()
  }

  /**
   * Get addresses for multiple chains
   */
  async addresses(chains?: Chain[]): Promise<Record<string, string>> {
    const chainsToDerive = chains ?? this._userChains
    return this.addressService.getAddresses(chainsToDerive)
  }

  /** Get addresses and concise per-chain failures without logging derivation errors. */
  async addressesDetailed(chains?: Chain[]): Promise<{
    addresses: Record<string, string>
    failures: AddressFailure[]
  }> {
    const chainsToDerive = chains ?? this._userChains
    return this.addressService.getAddressesDetailed(chainsToDerive)
  }

  /** Return requested vault chains that do not meet their address-key requirements. */
  getUnderivableChains(chains: Chain[] = this._userChains): Chain[] {
    return this.addressService.getUnderivableChains(chains)
  }

  // ===== BALANCE METHODS =====

  /**
   * Get balance for chain (with optional token).
   *
   * `tokenId` is a token ref: a symbol (`USDC`), a contract address, or a vault
   * token id — the same values `send()`/`swap()` accept. It is resolved through
   * `resolveTokenRefId` before it reaches the RPC layer, which needs the
   * contract address; an unrecognised ref is passed through untouched.
   */
  async balance(chain: Chain, tokenId?: string): Promise<Balance> {
    return this.balanceService.getBalance(chain, resolveTokenRefId(chain, tokenId, this.getTokens(chain)))
  }

  /**
   * Get balances for multiple chains
   */
  async balances(chains?: Chain[], includeTokens = false): Promise<Record<string, Balance>> {
    const chainsToFetch = chains || this._userChains
    return this.balanceService.getBalances({ chains: chainsToFetch, includeTokens })
  }

  /**
   * Get balances with price and fiat value data included.
   * Each Balance will have value (price per unit), fiatValue (total fiat),
   * and fiatCurrency populated.
   */
  async balancesWithPrices(
    chains?: Chain[],
    includeTokens = false,
    fiatCurrency?: FiatCurrency
  ): Promise<Record<string, Balance>> {
    return (await this.balancesWithPricesDetailed(chains, includeTokens, fiatCurrency)).balances
  }

  /** Get priced balances while retaining per-asset price failures. */
  async balancesWithPricesDetailed(
    chains?: Chain[],
    includeTokens = false,
    fiatCurrency?: FiatCurrency
  ): Promise<BalancesWithPricesResult> {
    const balances = await this.balances(chains, includeTokens)
    const currency = (fiatCurrency ?? this._currency ?? 'usd') as FiatCurrency

    const result: Record<string, Balance> = {}
    const nativeChains = [
      ...new Set(
        Object.values(balances)
          .filter(balance => !balance.tokenId)
          .map(balance => balance.chainId as Chain)
      ),
    ]
    const nativePrices =
      nativeChains.length > 0 ? await this.fiatValueService.getPrices(nativeChains, currency).catch(() => ({})) : {}
    const failures: BalancesWithPricesResult['failures'] = []

    await Promise.all(
      Object.entries(balances).map(async ([key, balance]) => {
        const chain = balance.chainId as Chain
        const tokens = balance.tokenId ? this.getTokens(chain) : []
        const trackedToken = tokens.find(token => token.id === balance.tokenId)
        const tokenId = balance.tokenId
          ? trackedToken
            ? trackedToken.contractAddress || trackedToken.id
            : resolveTokenRefId(chain, balance.tokenId, tokens)
          : undefined
        try {
          const price = balance.tokenId
            ? await this.fiatValueService.getPrice(chain, tokenId, currency)
            : (nativePrices[chain] ?? (await this.fiatValueService.getPrice(chain, undefined, currency)))
          const fiatValue = getCoinValue({ amount: BigInt(balance.amount), decimals: balance.decimals, price })

          result[key] = { ...balance, value: price, fiatValue, fiatCurrency: currency }
        } catch (error) {
          const unpricedBalance = { ...balance }
          delete unpricedBalance.value
          delete unpricedBalance.fiatValue
          delete unpricedBalance.fiatCurrency
          result[key] = unpricedBalance
          failures.push({
            chain,
            ...(tokenId === undefined ? {} : { tokenId }),
            error: error instanceof Error ? error.message : String(error),
          })
        }
      })
    )

    return { balances: result, failures }
  }

  /**
   * Force refresh balance (clear cache)
   */
  async updateBalance(chain: Chain, tokenId?: string): Promise<Balance> {
    return this.balanceService.updateBalance(chain, resolveTokenRefId(chain, tokenId, this.getTokens(chain)))
  }

  /**
   * Force refresh multiple balances
   */
  async updateBalances(chains?: Chain[], includeTokens = false): Promise<Record<string, Balance>> {
    const chainsToUpdate = chains || this._userChains
    return this.balanceService.updateBalances({ chains: chainsToUpdate, includeTokens })
  }

  // ===== GAS ESTIMATION =====

  /**
   * Get gas info for chain
   */
  async gas<C extends Chain>(chain: C): Promise<GasInfoForChain<C>> {
    return this.gasEstimationService.getGasInfo(chain)
  }

  // ===== TRANSACTION PREPARATION =====

  /**
   * Prepare a send transaction keysign payload
   */
  async prepareSendTx(params: {
    coin: AccountCoin
    receiver: string
    amount: bigint
    memo?: string
    destinationTag?: number
    feeSettings?: FeeSettings
    sendMaxAmount?: boolean
    /** TON only: pay the fee in the jetton being sent through the gasless relay. */
    tonGasless?: boolean
    allowDeath?: boolean
  }): Promise<KeysignPayload> {
    return this.transactionBuilder.prepareSendTx(params)
  }

  /**
   * Estimate a send transaction's network fee without signing or broadcasting.
   *
   * Network fees are denominated in the chain's native fee asset, including
   * when `coin` is a token — except for a gasless TON jetton send
   * (`tonGasless`), whose relay commission is charged in the jetton itself.
   * Pass `allowDeath` to price the `transfer_allow_death` call an explicit
   * account-emptying Polkadot or Bittensor send signs.
   * Use {@link getMaxSendAmount} when the desired result is a balance-aware
   * maximum rather than the fee for one specified send.
   */
  async estimateSendFee(params: {
    coin: AccountCoin
    receiver: string
    amount: bigint
    memo?: string
    destinationTag?: number
    feeSettings?: FeeSettings
    /** Price a send that spends the full available balance. */
    sendMaxAmount?: boolean
    /** TON only: pay the fee in the jetton being sent through the gasless relay. */
    tonGasless?: boolean
    allowDeath?: boolean
  }): Promise<SendFeeEstimate> {
    // Normalize once so the fee asset sees the same coin as the estimate (a jetton given by contractAddress).
    const normalized = { ...params, coin: normalizeAccountCoin(params.coin) }
    const feeAmountBase = await this.transactionBuilder.estimateSendFee(normalized)
    const feeCoin = getSendFeeCoin(normalized)

    return {
      feeAmountBase,
      feeDecimals: feeCoin.decimals,
      feeSymbol: feeCoin.ticker,
    }
  }

  /**
   * Prepare a contract call transaction keysign payload (EVM chains only).
   *
   * Encodes the function call via ABI and builds a keysign payload with the
   * calldata. Supports zero-value calls (approvals, governance, etc.).
   *
   * @example
   * ```typescript
   * const payload = await vault.prepareContractCallTx({
   *   chain: Chain.Polygon,
   *   contractAddress: '0x4D97DCd97eC945f40cF65F87097ACe5EA0476045',
   *   abi: parseAbi(['function setApprovalForAll(address,bool)']),
   *   functionName: 'setApprovalForAll',
   *   args: ['0xC5d563A36AE78145C45a50134d48A1215220f80a', true],
   *   senderAddress: await vault.address(Chain.Polygon),
   * })
   * const signature = await vault.sign({ transaction: payload, chain: Chain.Polygon })
   * const txHash = await vault.broadcastTx({ chain: Chain.Polygon, keysignPayload: payload, signature })
   * ```
   */
  async prepareContractCallTx(
    params: Omit<ContractCallTxParams, 'senderAddress'> & { senderAddress?: string }
  ): Promise<KeysignPayload> {
    const senderAddress = params.senderAddress ?? (await this.address(params.chain))
    return this.transactionBuilder.prepareContractCallTx({ ...params, senderAddress })
  }

  /** Prepare an already-built raw EVM transaction without caller-side payload patching. */
  async prepareRawEvmTx(
    params: Omit<PrepareRawEvmTxFromKeysParams, 'senderAddress'> & { senderAddress?: string }
  ): Promise<KeysignPayload> {
    const senderAddress = params.senderAddress ?? (await this.address(params.chain))
    return this.transactionBuilder.prepareRawEvmTx({ ...params, senderAddress })
  }

  /**
   * Get the maximum sendable amount for a coin, accounting for network fees
   *
   * Fetches the current balance, estimates the send fee, and calculates the
   * maximum amount that can be sent in a single call.
   *
   * @returns Balance, fee, and max sendable amount (all in base units)
   */
  async getMaxSendAmount(rawParams: {
    coin: AccountCoin
    receiver: string
    memo?: string
    destinationTag?: number
    feeSettings?: FeeSettings
    /** TON only: the relay commission is deducted from the jetton balance being sent. */
    tonGasless?: boolean
    allowDeath?: boolean
  }): Promise<MaxSendAmount> {
    const params = { ...rawParams, coin: normalizeAccountCoin(rawParams.coin) }
    const walletCore = await this.wasmProvider.getWalletCore()
    // Validate receiver before fetching balance so bad input doesn't waste a
    // network round-trip. computeMaxSendFromBalance re-validates for the
    // vault-free path; two checks at different layers is acceptable.
    if (
      !isValidRecipient({
        chain: params.coin.chain,
        address: params.receiver,
        walletCore,
      })
    ) {
      throw new VaultError(
        VaultErrorCode.InvalidConfig,
        withEvmChecksumHint(
          `Invalid receiver address for chain ${params.coin.chain}: ${params.receiver}`,
          params.receiver
        )
      )
    }
    // Fetch balance via BalanceService so cache / balanceUpdated event / VaultError
    // wrapping all fire. The vault-free `getMaxSendAmountFromKeys` skips these
    // (no cache/events in the MCP / agent context); vault callers must not.
    const [balance, nativeBalance] = await Promise.all([
      this.balanceService.getBalance(params.coin.chain, params.coin.id),
      params.coin.id === undefined ? undefined : this.balanceService.getBalance(params.coin.chain),
    ])
    return computeMaxSendFromBalance(
      vaultDataToIdentity(this.coreVault),
      {
        ...params,
        balance: BigInt(balance.amount),
        nativeBalance: nativeBalance === undefined ? undefined : BigInt(nativeBalance.amount),
      },
      walletCore
    )
  }

  /**
   * Extract message hashes from a KeysignPayload
   */
  async extractMessageHashes(keysignPayload: KeysignPayload): Promise<string[]> {
    return this.transactionBuilder.extractMessageHashes(keysignPayload)
  }

  /**
   * Prepare a SignAmino keysign payload for custom Cosmos messages
   *
   * SignAmino uses the legacy Amino (JSON) signing format, which is widely
   * supported across Cosmos SDK chains. Use this for governance votes,
   * staking operations, IBC transfers, and other custom messages.
   *
   * @param input - SignAmino transaction parameters
   * @param options - Optional signing options
   * @returns A KeysignPayload ready to be signed with the sign() method
   *
   * @example
   * ```typescript
   * const payload = await vault.prepareSignAminoTx({
   *   chain: Chain.Cosmos,
   *   coin: {
   *     chain: Chain.Cosmos,
   *     address: await vault.address(Chain.Cosmos),
   *     decimals: 6,
   *     ticker: 'ATOM',
   *   },
   *   msgs: [{
   *     type: 'cosmos-sdk/MsgVote',
   *     value: JSON.stringify({
   *       proposal_id: '123',
   *       voter: cosmosAddress,
   *       option: 'VOTE_OPTION_YES',
   *     }),
   *   }],
   *   fee: {
   *     amount: [{ denom: 'uatom', amount: '5000' }],
   *     gas: '200000',
   *   },
   * })
   * ```
   */
  async prepareSignAminoTx(input: SignAminoInput, options?: CosmosSigningOptions): Promise<KeysignPayload> {
    return this.transactionBuilder.prepareSignAminoTx(input, options)
  }

  /**
   * Prepare a SignDirect keysign payload for custom Cosmos messages
   *
   * SignDirect uses the modern Protobuf signing format, which is more
   * efficient and type-safe. Use this when you have pre-encoded transaction
   * bytes or need exact control over the transaction structure.
   *
   * @param input - SignDirect transaction parameters
   * @param options - Optional signing options
   * @returns A KeysignPayload ready to be signed with the sign() method
   *
   * @example
   * ```typescript
   * const payload = await vault.prepareSignDirectTx({
   *   chain: Chain.Cosmos,
   *   coin: {
   *     chain: Chain.Cosmos,
   *     address: await vault.address(Chain.Cosmos),
   *     decimals: 6,
   *     ticker: 'ATOM',
   *   },
   *   bodyBytes: encodedTxBodyBase64,
   *   authInfoBytes: encodedAuthInfoBase64,
   *   chainId: 'cosmoshub-4',
   *   accountNumber: '12345',
   * })
   * ```
   */
  async prepareSignDirectTx(input: SignDirectInput, options?: CosmosSigningOptions): Promise<KeysignPayload> {
    return this.transactionBuilder.prepareSignDirectTx(input, options)
  }

  // ===== TRANSACTION BROADCASTING =====

  /**
   * Broadcast a signed transaction to the blockchain network
   */
  async broadcastTx(params: { chain: Chain; keysignPayload: KeysignPayload; signature: Signature }): Promise<string> {
    const { chain, keysignPayload, signature } = params

    try {
      // Delegate to BroadcastService
      const txHash = await this.broadcastService.broadcastTx({ chain, keysignPayload, signature })

      // Emit success event
      this.emit('transactionBroadcast', {
        chain,
        txHash,
        keysignPayload,
      })

      return txHash
    } catch (error) {
      // BroadcastService already wraps errors in VaultError
      this.emit('error', error as Error)
      throw error
    }
  }

  /**
   * Broadcast a pre-signed raw transaction to the blockchain network
   *
   * This method is for advanced use cases where you construct and sign
   * transactions externally (e.g., with ethers.js or bitcoinjs-lib) and
   * just need to broadcast the final signed transaction bytes.
   *
   * @param params - Broadcast parameters
   * @param params.chain - Target blockchain
   * @param params.rawTx - Hex-encoded signed transaction (with or without 0x prefix)
   *
   * @returns Transaction hash on success
   *
   * @throws {VaultError} With code BroadcastFailed if broadcast fails
   * @throws {VaultError} With code UnsupportedChain if chain is not yet supported
   *
   * @example
   * ```typescript
   * // Build and sign transaction with ethers.js
   * const signedTx = await ethersWallet.signTransaction(tx)
   *
   * // Broadcast via SDK
   * const txHash = await vault.broadcastRawTx({
   *   chain: Chain.Ethereum,
   *   rawTx: signedTx,
   * })
   * console.log(`Transaction: ${txHash}`)
   * ```
   */
  async broadcastRawTx(params: { chain: Chain; rawTx: string }): Promise<string> {
    const { chain, rawTx } = params

    try {
      const txHash = await this.rawBroadcastService.broadcastRawTx({ chain, rawTx })

      // Emit success event
      this.emit('transactionBroadcast', {
        chain,
        txHash,
        raw: true,
      })

      return txHash
    } catch (error) {
      this.emit('error', error as Error)
      throw error
    }
  }

  // ===== TRANSACTION STATUS =====

  /**
   * Check the status of a previously broadcast transaction
   *
   * Queries the blockchain to determine whether a transaction is pending,
   * confirmed (success), or failed (error). Supports all chain types.
   *
   * @param params.chain - The blockchain the transaction was broadcast on
   * @param params.txHash - The transaction hash to check
   * @returns Transaction status with optional receipt info (fees paid)
   *
   * @example
   * ```typescript
   * const txHash = await vault.broadcastTx({ chain, keysignPayload, signature })
   *
   * // Check status
   * const result = await vault.getTxStatus({ chain: Chain.Ethereum, txHash })
   * if (result.status === 'success') {
   *   console.log(`Confirmed! Fee: ${result.receipt?.feeAmount}`)
   * }
   * ```
   */
  async getTxStatus(params: { chain: Chain; txHash: string; lastValidBlockHeight?: number }): Promise<TxStatusResult> {
    const { chain, txHash, lastValidBlockHeight } = params

    try {
      // NEAR looks a transaction up by (hash, sender); an outgoing broadcast's sender is this vault.
      const senderAccountId = chain === Chain.Near ? await this.address(Chain.Near) : undefined

      const result = await coreTxStatus({ chain, hash: txHash, lastValidBlockHeight, senderAccountId })

      if (result.status === 'success') {
        this.emit('transactionConfirmed', { chain, txHash, receipt: result.receipt })
      } else if (result.status === 'error' || result.status === 'expired') {
        this.emit('transactionFailed', { chain, txHash })
      }

      return result
    } catch (error) {
      throw new VaultError(
        VaultErrorCode.NetworkError,
        `Failed to get transaction status for ${txHash} on ${chain}: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error : undefined
      )
    }
  }

  // ===== SWAP OPERATIONS =====

  /**
   * Get a swap quote for exchanging tokens
   *
   * Fetches quotes from the best available provider (1inch, KyberSwap, LiFi,
   * THORChain, or MayaChain) based on the token pair and chains.
   *
   * @param params - Swap quote parameters
   * @param params.fromCoin - Source coin (AccountCoin or SimpleCoinInput)
   * @param params.toCoin - Destination coin
   * @param params.amount - Amount to swap (human-readable, e.g., 1.5 for 1.5 ETH)
   * @param params.referral - Optional referral address for affiliate fees
   * @param params.affiliateBps - Affiliate fee in basis points (e.g., 50 = 0.5%)
   *
   * @returns SwapQuoteResult with estimated output, provider, and approval status
   *
   * @example
   * ```typescript
   * const quote = await vault.getSwapQuote({
   *   fromCoin: { chain: Chain.Ethereum, address, decimals: 18, ticker: 'ETH' },
   *   toCoin: { chain: Chain.Ethereum, address, decimals: 6, ticker: 'USDC', id: '0xa0b...' },
   *   amount: 1.5,
   * });
   * console.log(`You'll receive ~${quote.estimatedOutput} USDC via ${quote.provider}`);
   * ```
   */
  async getSwapQuote(params: SwapQuoteParams): Promise<SwapQuoteResult> {
    const quoteResult = await this.swapService.getQuote(params)

    // Enrich with balance + max swappable amount (best-effort)
    let balance = 0n
    let maxSwapable = 0n
    let estimatedNetworkFee: bigint | undefined
    let resolvedFromCoin: AccountCoin | undefined
    try {
      resolvedFromCoin = await this.resolveSwapQuoteCoin(params.fromCoin, quoteResult.fromCoin)
      const balanceResult = await this.balanceService.getBalance(resolvedFromCoin.chain, resolvedFromCoin.id)
      balance = BigInt(balanceResult.amount)
      const feeAwareMaximum = await this.getFeeAwareMaxSwapable({
        quoteResult,
        fromCoin: resolvedFromCoin,
        balance,
      })
      maxSwapable = feeAwareMaximum.maxSwapable
      estimatedNetworkFee = feeAwareMaximum.estimatedNetworkFee
    } catch {
      // Balance enrichment is best-effort — quote is still valid without it
    }

    const warnings = [...quoteResult.warnings]
    if ('native' in quoteResult.quote.quote) {
      try {
        resolvedFromCoin ??= await this.resolveSwapQuoteCoin(params.fromCoin, quoteResult.fromCoin)
        const resolvedToCoin = await this.resolveSwapQuoteCoin(params.toCoin, quoteResult.toCoin)
        const quotedAmount = toChainAmount(params.amount, resolvedFromCoin.decimals)
        const minimum = await this.getRecommendedMinimumInSourceBaseUnits({
          quoteResult,
          fromCoin: resolvedFromCoin,
          toCoin: resolvedToCoin,
        })

        if (minimum !== undefined && quotedAmount < minimum) {
          const { swapChain } = quoteResult.quote.quote.native
          warnings.push(
            `Amount ${this.formatUnits(quotedAmount, resolvedFromCoin.decimals)} ${resolvedFromCoin.ticker} is below ${swapChain}'s recommended minimum of ${this.formatUnits(minimum, resolvedFromCoin.decimals)} ${resolvedFromCoin.ticker}; the swap may fail or be refunded net of fees.`
          )
        }
      } catch {
        // A quote remains usable when its optional minimum recommendation cannot be normalized.
      }
    }

    const fees =
      estimatedNetworkFee !== undefined
        ? { network: estimatedNetworkFee, total: estimatedNetworkFee }
        : quoteResult.fees
    const feesFiat =
      estimatedNetworkFee !== undefined
        ? await this.swapService.getFeesFiat(fees, resolvedFromCoin!.chain, params.fiatCurrency)
        : quoteResult.feesFiat

    return { ...quoteResult, fees, feesFiat, warnings, balance, maxSwapable }
  }

  /**
   * Prepare a swap transaction for signing
   *
   * Builds a KeysignPayload ready to be signed. If the source token is an ERC-20
   * and approval is needed, the payload will include approval information.
   *
   * @param params - Swap transaction parameters
   * @param params.fromCoin - Source coin
   * @param params.toCoin - Destination coin
   * @param params.amount - Amount to swap
   * @param params.swapQuote - Quote from getSwapQuote()
   * @param params.autoApprove - If true, approval is handled internally (default: false)
   *
   * @returns SwapPrepareResult with keysignPayload and optional approvalPayload
   *
   * @example
   * ```typescript
   * const { keysignPayload, approvalPayload } = await vault.prepareSwapTx({
   *   fromCoin,
   *   toCoin,
   *   amount: 1.5,
   *   swapQuote: quote,
   * });
   *
   * // Handle approval if needed
   * if (approvalPayload) {
   *   const sig = await vault.sign({ transaction: approvalPayload, chain });
   *   await vault.broadcastTx({ chain, keysignPayload: approvalPayload, signature: sig });
   * }
   *
   * // Sign and broadcast swap
   * const signature = await vault.sign({ transaction: keysignPayload, chain });
   * const txHash = await vault.broadcastTx({ chain, keysignPayload, signature });
   * ```
   */
  async prepareSwapTx(params: SwapTxParams): Promise<SwapPrepareResult> {
    return this.swapService.prepareSwapTx(params)
  }

  /**
   * Check if swap is supported between two chains
   *
   * @param fromChain - Source chain
   * @param toChain - Destination chain
   * @returns true if swapping is supported between these chains
   */
  isSwapSupported(fromChain: Chain, toChain: Chain): boolean {
    return this.swapService.isSwapSupported(fromChain, toChain)
  }

  /**
   * Get list of chains that support swapping
   *
   * @returns Array of chains that can be used for swaps
   */
  getSupportedSwapChains(): readonly Chain[] {
    return this.swapService.getSupportedChains()
  }

  /**
   * Get ERC-20 token allowance for a spender
   *
   * @param coin - The token to check allowance for
   * @param spender - The spender address (usually DEX router)
   * @returns Current allowance amount
   */
  async getTokenAllowance(coin: AccountCoin, spender: string): Promise<bigint> {
    return this.swapService.getAllowance(coin, spender)
  }

  /**
   * Get the user's current VULT discount tier based on token holdings
   *
   * The discount tier is determined by the user's VULT token balance and
   * Thorguard NFT ownership on Ethereum. Higher tiers get lower swap fees.
   *
   * @returns Discount tier ('bronze' | 'silver' | 'gold' | 'platinum' | 'diamond' | 'ultimate') or null
   *
   * @example
   * ```typescript
   * const tier = await vault.getDiscountTier()
   * if (tier) {
   *   console.log(`You have ${tier} tier - reduced swap fees!`)
   * }
   * ```
   */
  async getDiscountTier(): Promise<string | null> {
    return this.discountTierService.getDiscountTier()
  }

  /**
   * Force refresh the discount tier (after acquiring more VULT)
   *
   * Call this after the user acquires more VULT tokens or a Thorguard NFT
   * to immediately recalculate their discount tier.
   *
   * @returns Updated discount tier or null
   */
  async updateDiscountTier(): Promise<string | null> {
    this.discountTierService.invalidateCache()
    return this.discountTierService.getDiscountTier()
  }

  // ===== TOKEN MANAGEMENT =====

  /**
   * Set tokens for a specific chain.
   * @param chain - The blockchain chain
   * @param tokens - Array of tokens to set
   */
  async setTokens(chain: Chain, tokens: Token[]): Promise<void> {
    return this.balanceService.setTokens(chain, tokens)
  }

  /**
   * Add a single token to a chain.
   * @param chain - The blockchain chain
   * @param token - Token to add
   */
  async addToken(chain: Chain, token: Token): Promise<void> {
    return this.balanceService.addToken(chain, token)
  }

  /**
   * Remove a token from a chain.
   * @param chain - The blockchain chain
   * @param tokenId - Token contract address or identifier
   */
  async removeToken(chain: Chain, tokenId: string): Promise<boolean> {
    return this.balanceService.removeToken(chain, tokenId)
  }

  /**
   * Get tokens for a specific chain.
   * @param chain - The blockchain chain
   * @returns Array of tokens on the chain
   */
  getTokens(chain: Chain): Token[] {
    return this._tokens[chain] || []
  }

  // ===== CHAIN MANAGEMENT =====

  /**
   * Set the active chains for this vault.
   * @param chains - Array of chains to enable
   */
  async setChains(chains: Chain[]): Promise<void> {
    return this.preferencesService.setChains(chains)
  }

  /**
   * Add a single chain to this vault.
   * @param chain - Chain to add
   */
  async addChain(chain: Chain): Promise<void> {
    return this.preferencesService.addChain(chain)
  }

  /**
   * Remove a chain from this vault.
   * @param chain - Chain to remove
   */
  async removeChain(chain: Chain): Promise<void> {
    return this.preferencesService.removeChain(chain)
  }

  /**
   * Reset chains to SDK default configuration.
   */
  async resetToDefaultChains(): Promise<void> {
    return this.preferencesService.resetToDefaultChains()
  }

  // ===== CURRENCY MANAGEMENT =====

  /**
   * Set the vault's preferred fiat currency.
   * @param currency - Currency code (e.g., 'usd', 'eur')
   */
  async setCurrency(currency: string): Promise<void> {
    return this.preferencesService.setCurrency(currency)
  }

  // ===== FIAT VALUE OPERATIONS =====

  /**
   * Get fiat value for a specific asset.
   * @param chain - The blockchain chain
   * @param tokenId - Optional token identifier (omit for native asset)
   * @param fiatCurrency - Optional currency override (defaults to vault currency)
   * @returns Fiat value information
   */
  async getValue(chain: Chain, tokenId?: string, fiatCurrency?: FiatCurrency): Promise<Value> {
    const value = await this.fiatValueService.getValue(chain, tokenId, fiatCurrency)
    return value
  }

  /**
   * Get fiat values for all assets on a chain (native + tokens).
   * @param chain - The blockchain chain
   * @param fiatCurrency - Optional currency override
   * @returns Map of asset identifiers to fiat values
   */
  async getValues(chain: Chain, fiatCurrency?: FiatCurrency): Promise<Record<string, Value>> {
    return this.fiatValueService.getValues(chain, fiatCurrency)
  }

  /**
   * Get fiat values and per-asset failures for all assets on a chain.
   * @param chain - The blockchain chain
   * @param fiatCurrency - Optional currency override
   */
  async getValuesDetailed(chain: Chain, fiatCurrency?: FiatCurrency): Promise<FiatValuesResult> {
    return this.fiatValueService.getValuesDetailed(chain, fiatCurrency)
  }

  /**
   * Refresh price data for specified chain or all chains.
   * @param chain - Chain to update, or 'all' for all chains
   */
  async updateValues(chain: Chain | 'all'): Promise<void> {
    const failures = await this.fiatValueService.updateValuesDetailed(chain)
    // Emit event
    this.emit('valuesUpdated', { chain, failures })
  }

  /**
   * Get total portfolio value across all chains and tokens.
   * @param fiatCurrency - Optional currency override
   * @returns Total portfolio value
   */
  async getTotalValue(fiatCurrency?: FiatCurrency): Promise<Value> {
    return this.fiatValueService.getTotalValue(fiatCurrency)
  }

  /** Get the total for priced assets and report every asset omitted from it. */
  async getTotalValueDetailed(fiatCurrency?: FiatCurrency): Promise<TotalValueDetailedResult> {
    return this.fiatValueService.getTotalValueDetailed(fiatCurrency)
  }

  /**
   * Force recalculation of total portfolio value (invalidates cache).
   * @param fiatCurrency - Optional currency override
   * @returns Updated total portfolio value
   */
  async updateTotalValue(fiatCurrency?: FiatCurrency): Promise<Value> {
    const totalValue = await this.fiatValueService.updateTotalValue(fiatCurrency)
    // Emit event
    this.emit('totalValueUpdated', { value: totalValue })
    return totalValue
  }

  // ===== FIAT ON-RAMP =====

  /**
   * Generate a Banxa fiat on-ramp URL for buying crypto
   * with funds sent to this vault's address.
   *
   * Returns null if chain is not supported by Banxa.
   *
   * @param chain - The chain to buy on
   * @param ticker - Token ticker (defaults to chain's native coin)
   */
  async getBuyUrl(chain: Chain, ticker?: string): Promise<string | null> {
    if (!banxaSupportedChains.includes(chain as any)) {
      return null
    }
    const address = await this.address(chain)
    const coinTicker = ticker ?? chainFeeCoin[chain].ticker
    return getBanxaBuyUrl({ address, ticker: coinTicker, chain: chain as any })
  }

  // ===== TOKEN DISCOVERY =====

  /**
   * Discover tokens with non-zero balances at this vault's address.
   * Supported: EVM (via 1Inch), Solana (via Jupiter), Cosmos (via RPC).
   *
   * @param chain - The chain to scan for tokens
   * @returns Array of discovered tokens with balance info
   */
  async discoverTokens(chain: Chain): Promise<DiscoveredToken[]> {
    return this.tokenDiscoveryService.discoverTokens(chain)
  }

  /**
   * Resolve token metadata by canonical chain-specific token ID.
   * Checks known tokens registry first, then resolves from chain APIs.
   * Supported: EVM, Solana, Cosmos, TRON.
   *
   * @param chain - The chain the token is on
   * @param tokenId - The token's canonical chain-specific identifier
   * @returns Token metadata (ticker, decimals, logo, priceProviderId)
   */
  async resolveToken(chain: Chain, tokenId: string): Promise<TokenInfo> {
    return this.tokenDiscoveryService.resolveToken(chain, tokenId)
  }

  // ===== SECURITY SCANNING =====

  /**
   * Validate a transaction for security risks before signing.
   * Uses Blockaid to detect malicious contracts, phishing, etc.
   *
   * Supported: EVM chains, Solana, Sui, Bitcoin.
   * Returns null for unsupported chains.
   *
   * @param keysignPayload - From prepareSendTx(), prepareSwapTx(), etc.
   * @returns Validation result with risk level, or null if unsupported
   */
  async validateTransaction(keysignPayload: KeysignPayload): Promise<TransactionValidationResult | null> {
    return this.securityService.validateTransaction(keysignPayload)
  }

  /**
   * Simulate a transaction to preview asset changes before signing.
   *
   * Supported: EVM chains, Solana.
   * Returns null for unsupported chains.
   *
   * @param keysignPayload - From prepareSendTx(), prepareSwapTx(), etc.
   * @returns Simulation result, or null if unsupported
   */
  async simulateTransaction(keysignPayload: KeysignPayload): Promise<TransactionSimulationResult | null> {
    return this.securityService.simulateTransaction(keysignPayload)
  }

  // ===== COMPOUND WRAPPER METHODS =====

  /** Sign a message. EVM: EIP-191 (keccak256). Others: SHA-256. */
  async signMessage(
    message: string,
    chain: Chain = Chain.Ethereum,
    options?: { signal?: AbortSignal }
  ): Promise<MessageSignature> {
    if (!message) throw new VaultError(VaultErrorCode.InvalidConfig, 'Message cannot be empty')

    const chainKind = getChainKind(chain)
    const algorithm = signatureAlgorithms[chainKind] === 'ecdsa' ? 'ECDSA' : 'EdDSA'
    const msgBytes = new TextEncoder().encode(message)
    const hash = chainKind === 'evm' ? computePersonalSignHash(message) : sha256(msgBytes)

    const sig = await this.signBytes({ data: hash, chain }, options)
    return { signature: sig.signature.startsWith('0x') ? sig.signature : '0x' + sig.signature, chain, algorithm }
  }

  /** All balances across configured chains as a flat array. */
  async allBalances(includeTokens = true): Promise<Balance[]> {
    return Object.values(await this.balances(this._userChains, includeTokens))
  }

  /** Portfolio overview: balances with fiat values + total. */
  async portfolio(fiatCurrency?: FiatCurrency): Promise<Portfolio> {
    const currency = (fiatCurrency ?? this._currency ?? 'usd') as FiatCurrency
    const result = await this.balancesWithPricesDetailed(this._userChains, true, currency)
    const balances = Object.values(result.balances)
    const total = balances.reduce((sum, b) => sum + (b.fiatValue ?? 0), 0)
    return { balances, totalValue: total.toFixed(2), currency, failures: result.failures }
  }

  /**
   * Send tokens. Use amount "max" for the native balance minus fees, or the full token balance when native gas is covered. Set dryRun for fee estimates without signing.
   * `gasless` (TON jettons on a W5 account) pays the fee in the jetton itself through the relay, so no TON is needed.
   * `allowDeath` empties a Polkadot or Bittensor account with `transfer_allow_death` — the chain reaps it below the existential deposit — so only pass it for an explicit user choice with the reap disclosed.
   */
  async send(params: {
    chain: Chain
    to: string
    amount: string
    symbol?: string
    memo?: string
    destinationTag?: number
    allowDeath?: boolean
    dryRun?: boolean
    gasless?: boolean
  }): Promise<SendResult> {
    const { chain, to, amount, symbol, memo, destinationTag, allowDeath, dryRun, gasless } = params
    const tokenInfo = this.resolveTokenInfo(chain, symbol)
    const coin = this.buildAccountCoin(chain, await this.address(chain), tokenInfo)
    const tonGasless = chain === Chain.Ton && Boolean(tokenInfo.contractAddress) && gasless === true

    let amountBigInt: bigint
    if (amount === 'max') {
      const maxInfo = await this.getMaxSendAmount({ coin, receiver: to, memo, destinationTag, tonGasless, allowDeath })
      if (maxInfo.maxSendable <= 0n)
        throw new VaultError(VaultErrorCode.InvalidAmount, 'Insufficient balance to cover network fees')
      amountBigInt = maxInfo.maxSendable
    } else {
      amountBigInt = this.parseAmount(amount, tokenInfo.decimals)
    }

    const keysignPayload = await this.prepareSendTx({
      coin,
      receiver: to,
      amount: amountBigInt,
      memo,
      destinationTag,
      // This is the one place the SDK knows MAX was asked for rather than inferring
      // it, so the payload records it here or nowhere.
      sendMaxAmount: amount === 'max',
      tonGasless,
      allowDeath,
    })

    if (dryRun) {
      const fee = await this.transactionBuilder.estimateSendFee({
        coin,
        receiver: to,
        amount: amountBigInt,
        memo,
        destinationTag,
        sendMaxAmount: amount === 'max',
        tonGasless,
        allowDeath,
      })
      // The network fee is paid in the chain's native asset, never in the token
      // being sent — except for a relayed TON send, whose commission is charged
      // in the jetton itself. Formatting a native fee with the token's decimals
      // (and adding it to the token amount) produced a nonsense quote for every
      // token send — USDC's 6 decimals applied to a wei-denominated gas fee
      // reads as hundreds of millions of USDC, and `total` then failed any
      // balance comparison.
      const feeCoin = getSendFeeCoin({ coin, tonGasless })
      const feePaidInSentAsset = !tokenInfo.contractAddress || tonGasless
      return {
        dryRun: true,
        ...(tokenInfo.contractAddress ? { contractAddress: tokenInfo.contractAddress } : {}),
        fee: this.formatUnits(fee, feeCoin.decimals),
        feeSymbol: feeCoin.ticker,
        // Denominated in the asset being sent, so it is directly comparable to
        // that asset's balance. Only a send whose fee is charged in that same
        // asset debits the fee from it.
        total: this.formatUnits(feePaidInSentAsset ? amountBigInt + fee : amountBigInt, tokenInfo.decimals),
        keysignPayload,
      }
    }

    const messageHashes = await this.extractMessageHashes(keysignPayload)
    const signature = await this.sign({ transaction: keysignPayload, chain, messageHashes })
    return { dryRun: false, txHash: await this.broadcastTx({ chain, keysignPayload, signature }), chain }
  }

  /** Swap tokens. Use amount "max" to swap entire balance. Set dryRun for quote without signing. */
  async swap(params: {
    fromChain: Chain
    fromSymbol: string
    toChain: Chain
    toSymbol: string
    amount: string
    recipient?: string
    slippageTolerance?: number
    excludeProviders?: import('./swap-types').SwapQuoteParams['excludeProviders']
    dryRun?: boolean
  }): Promise<CompoundSwapResult> {
    const { fromChain, fromSymbol, toChain, toSymbol, amount, recipient, slippageTolerance, excludeProviders, dryRun } =
      params
    const fromToken = this.resolveTokenInfo(fromChain, fromSymbol)
    const toToken = this.resolveTokenInfo(toChain, toSymbol)
    const [fromAddress, defaultToAddress] = await Promise.all([this.address(fromChain), this.address(toChain)])
    const normalizedRecipient = recipient?.trim() || undefined
    const toAddress = normalizedRecipient ?? defaultToAddress
    const fromCoin = this.buildAccountCoin(fromChain, fromAddress, fromToken)
    const toCoin = this.buildAccountCoin(toChain, toAddress, toToken)

    let resolvedAmount = amount
    // Reusable when the fee-aware ceiling turns out to BE the whole balance -
    // there is then nothing to re-quote and the probe is the final quote.
    let maxProbeQuote: SwapQuoteResult | undefined
    let maxRequoteExcludeProviders: SwapQuoteParams['excludeProviders']

    const feeAwareMaxError = () =>
      new VaultError(
        VaultErrorCode.InvalidAmount,
        `Cannot compute a fee-aware max for this ${fromToken.ticker} route: the source-chain fee is only known at ` +
          `broadcast time. Estimate the fee separately and pass an explicit amount instead of "max".`
      )

    if (amount === 'max') {
      const bal = await this.balanceService.getBalance(fromChain, fromToken.contractAddress)
      const balance = BigInt(bal.amount)
      if (balance <= 0n) throw new VaultError(VaultErrorCode.InvalidAmount, 'Zero balance — nothing to swap')

      // Quote at the full balance FIRST, purely to learn this route's
      // `maxSwapable`. Committing the full balance directly (what this used to
      // do) over-commits a native swap by exactly the network fee, so it fails
      // at prepare/broadcast with insufficient funds - after the caller has
      // already been told the swap was viable. `send({ amount: 'max' })` has
      // always resolved its ceiling before building; this brings swap in line.
      const fullAmount = this.validateHumanSwapAmount(this.formatUnits(balance, fromToken.decimals), fromToken.decimals)
      const probe = await this.getSwapQuote({
        fromCoin,
        toCoin,
        amount: fullAmount,
        recipient: normalizedRecipient,
        slippageTolerance,
        excludeProviders,
      })

      // 0n means "not computable from this quote", NOT "nothing is swappable":
      // deposit-channel (transfer) routes price the source-chain fee at
      // broadcast time, so the quote cannot say what is safe. Fail closed with
      // an actionable message rather than guess a fee on a fund path.
      //
      // The typeof check is deliberate belt-and-braces: `getSwapQuote` always
      // populates `maxSwapable`, but an override or a partial quote must land
      // in the fail-closed branch rather than fall through into an over-commit.
      if (typeof probe.maxSwapable !== 'bigint' || probe.maxSwapable <= 0n) {
        throw feeAwareMaxError()
      }

      if (probe.maxSwapable >= balance) {
        // Token route - gas is paid in the native asset, so the whole token
        // balance is swappable and the probe already quotes the final amount.
        resolvedAmount = fullAmount
        maxProbeQuote = probe
      } else {
        if (!probe.quote?.quote) throw feeAwareMaxError()
        const probeProvider = getSwapQuoteProviderExcludeName(probe.quote.quote)
        maxRequoteExcludeProviders = [
          ...(excludeProviders ?? []),
          ...providerPreferenceOrder.filter(providerName => providerName !== probeProvider),
        ]
        resolvedAmount = this.formatUnits(probe.maxSwapable, fromToken.decimals)
      }
    }
    let normalizedAmount = this.validateHumanSwapAmount(resolvedAmount, fromToken.decimals)

    let quote =
      maxProbeQuote ??
      (await this.getSwapQuote({
        fromCoin,
        toCoin,
        amount: normalizedAmount,
        recipient: normalizedRecipient,
        slippageTolerance,
        excludeProviders: maxRequoteExcludeProviders ?? excludeProviders,
      }))
    if (amount === 'max' && !fromCoin.id) {
      if (quote.maxSwapable <= 0n) throw feeAwareMaxError()

      let committedAmountBaseUnits = toChainAmount(normalizedAmount, fromToken.decimals)
      if (committedAmountBaseUnits > quote.maxSwapable) {
        committedAmountBaseUnits = quote.maxSwapable
        normalizedAmount = this.validateHumanSwapAmount(
          this.formatUnits(committedAmountBaseUnits, fromToken.decimals),
          fromToken.decimals
        )
        quote = await this.getSwapQuote({
          fromCoin,
          toCoin,
          amount: normalizedAmount,
          recipient: normalizedRecipient,
          slippageTolerance,
          excludeProviders: maxRequoteExcludeProviders,
        })

        if (quote.maxSwapable <= 0n) throw feeAwareMaxError()
        if (quote.maxSwapable < committedAmountBaseUnits) {
          throw new VaultError(
            VaultErrorCode.InvalidAmount,
            'The source-chain fee changed between quotes; retry the swap.'
          )
        }
      }
    }
    if (amount === 'max' && quote.quote?.quote && 'native' in quote.quote.quote) {
      const committedAmountBaseUnits = toChainAmount(normalizedAmount, fromToken.decimals)
      const minimum = await this.getRecommendedMinimumInSourceBaseUnits({
        quoteResult: quote,
        fromCoin,
        toCoin,
      })
      if (minimum !== undefined && committedAmountBaseUnits < minimum) {
        const minAmountInHuman = this.formatUnits(minimum, fromToken.decimals)
        const message =
          `Max swappable ${normalizedAmount} ${fromToken.ticker} is below ${quote.quote.quote.native.swapChain}'s recommended minimum of ${minAmountInHuman} ${fromToken.ticker}; ` +
          'the swap would likely fail or be refunded net of fees. Increase the balance or choose another route.'
        throw new VaultError(
          VaultErrorCode.InvalidAmount,
          message,
          new SwapError(SwapErrorCode.AmountBelowMinimum, message, {
            minAmountInBaseUnits: minimum.toString(),
            minAmountInHuman,
            ticker: fromToken.ticker,
          })
        )
      }
    }
    if (dryRun) return { dryRun: true, quote, amount: normalizedAmount }

    const { keysignPayload, approvalPayload } = await this.prepareSwapTx({
      fromCoin,
      toCoin,
      amount: normalizedAmount,
      swapQuote: quote,
    })
    if (approvalPayload) {
      const approvalHashes = await this.extractMessageHashes(approvalPayload)
      const approvalSig = await this.sign({
        transaction: approvalPayload,
        chain: fromChain,
        messageHashes: approvalHashes,
      })
      const approvalHash = await this.broadcastTx({
        chain: fromChain,
        keysignPayload: approvalPayload,
        signature: approvalSig,
      })
      await this.waitForConfirmation(fromChain, approvalHash)
    }

    const messageHashes = await this.extractMessageHashes(keysignPayload)
    const signature = await this.sign({ transaction: keysignPayload, chain: fromChain, messageHashes })
    return {
      dryRun: false,
      txHash: await this.broadcastTx({ chain: fromChain, keysignPayload, signature }),
      chain: fromChain,
      quote,
      amount: normalizedAmount,
    }
  }

  /**
   * Sign and broadcast a THORChain / MayaChain `MsgDeposit`.
   *
   * The memo carries the routing — LP add (`+:POOL[:PAIRED]`),
   * LP remove (`-:POOL:BPS[:ASSET]`), or other deposit-style intents.
   * `amountBaseUnits` is the native asset in base units (RUNE: 1e8 per
   * unit; CACAO: 1e10 per unit) and is passed through verbatim.
   *
   * **No balance-fee refinement.** Unlike `send`, this method does not
   * cap `amountBaseUnits` at `balance - fee`. LP amounts are
   * caller-controlled (asymmetric deposit size for `+:`, dust constant
   * for `-:`) and must pass through untouched, so the helper skips
   * `refineKeysignAmount`. Callers are responsible for ensuring
   * sufficient balance; insufficient-funds surfaces at broadcast time,
   * not at preflight. (For preflight, query `vault.balance(chain)`
   * separately before calling this method.)
   *
   * @example
   * ```typescript
   * // LP add: deposit 1 RUNE asymmetric into the BTC.BTC pool
   * const result = await vault.signMsgDeposit({
   *   chain: Chain.THORChain,
   *   amountBaseUnits: 100_000_000n,
   *   memo: '+:BTC.BTC',
   * })
   * ```
   */
  async signMsgDeposit(params: {
    chain: Chain
    amountBaseUnits: string | bigint
    memo: string
  }): Promise<{ chain: Chain; txHash: string }> {
    const { chain, memo } = params
    if (chain !== Chain.THORChain && chain !== Chain.MayaChain) {
      throw new VaultError(
        VaultErrorCode.UnsupportedChain,
        `signMsgDeposit: only THORChain and MayaChain supported, got ${chain}`
      )
    }
    let amountBaseUnits: bigint
    try {
      amountBaseUnits =
        typeof params.amountBaseUnits === 'string' ? BigInt(params.amountBaseUnits) : params.amountBaseUnits
    } catch (error) {
      // BigInt('1.5'), BigInt(''), BigInt('abc'), etc. throw raw SyntaxError.
      // Wrap so the public SDK surface keeps the VaultError contract — MCP /
      // agent callers that hit this method directly (vs the CLI executor,
      // which pre-validates with MAX_AMOUNT_DIGITS) get a coded error.
      throw new VaultError(
        VaultErrorCode.InvalidAmount,
        `signMsgDeposit: amountBaseUnits "${params.amountBaseUnits}" is not a valid integer base-unit string`,
        error instanceof Error ? error : undefined
      )
    }
    if (amountBaseUnits <= 0n) {
      throw new VaultError(VaultErrorCode.InvalidAmount, 'signMsgDeposit: amountBaseUnits must be greater than zero')
    }
    if (!memo) {
      throw new VaultError(VaultErrorCode.InvalidConfig, 'signMsgDeposit: memo is required')
    }

    const tokenInfo = this.resolveTokenInfo(chain)
    const coin = this.buildAccountCoin(chain, await this.address(chain), tokenInfo)

    const keysignPayload = await this.transactionBuilder.prepareThorchainMsgDepositTx({
      coin,
      amountBaseUnits,
      memo,
    })
    const messageHashes = await this.extractMessageHashes(keysignPayload)
    const signature = await this.sign({ transaction: keysignPayload, chain, messageHashes })
    return {
      chain,
      txHash: await this.broadcastTx({ chain, keysignPayload, signature }),
    }
  }

  /**
   * Call an EVM smart contract function. Set dryRun for payload without signing.
   *
   * @example
   * ```typescript
   * // ERC-1155 setApprovalForAll
   * const result = await vault.contractCall({
   *   chain: Chain.Polygon,
   *   contractAddress: '0x4D97DCd97eC945f40cF65F87097ACe5EA0476045',
   *   abi: parseAbi(['function setApprovalForAll(address operator, bool approved)']),
   *   functionName: 'setApprovalForAll',
   *   args: ['0xC5d563A36AE78145C45a50134d48A1215220f80a', true],
   * })
   * ```
   */
  async contractCall(params: {
    chain: Chain
    contractAddress: string
    abi: readonly unknown[]
    functionName: string
    args?: readonly unknown[]
    value?: bigint
    dryRun?: boolean
  }): Promise<ContractCallResult> {
    const { dryRun, ...txParams } = params
    const keysignPayload = await this.prepareContractCallTx(txParams)

    if (dryRun) return { dryRun: true, keysignPayload }

    const { chain } = params
    const messageHashes = await this.extractMessageHashes(keysignPayload)
    const signature = await this.sign({ transaction: keysignPayload, chain, messageHashes })
    return { dryRun: false, txHash: await this.broadcastTx({ chain, keysignPayload, signature }), chain }
  }

  // ===== PRIVATE HELPERS =====

  private async resolveSwapQuoteCoin(
    input: SwapQuoteParams['fromCoin'],
    resolved: SwapQuoteResult['fromCoin']
  ): Promise<AccountCoin> {
    const address = 'address' in input ? input.address : await this.address(resolved.chain)
    return {
      chain: resolved.chain,
      address,
      ticker: resolved.ticker,
      decimals: resolved.decimals,
      ...(resolved.tokenId ? { id: resolved.tokenId } : {}),
    }
  }

  private async getFeeAwareMaxSwapable({
    quoteResult,
    fromCoin,
    balance,
  }: {
    quoteResult: SwapQuoteBase
    fromCoin: AccountCoin
    balance: bigint
  }): Promise<{ maxSwapable: bigint; estimatedNetworkFee?: bigint }> {
    const { quote } = quoteResult.quote
    let routerDepositFee: bigint | undefined
    if ('native' in quote && isOneOf(fromCoin.chain, Object.values(EvmChain))) {
      routerDepositFee = (await getEvmRouterDepositFee(fromCoin.chain)).fee
    }

    if (fromCoin.id) {
      return {
        maxSwapable: balance,
        ...(routerDepositFee === undefined ? {} : { estimatedNetworkFee: routerDepositFee }),
      }
    }

    let fee = quoteResult.fees.network
    if (fee === 0n) {
      if (!('native' in quote)) return { maxSwapable: 0n }

      const sendFee = await this.transactionBuilder.estimateSendFee({
        coin: fromCoin,
        receiver: getSwapDestinationAddress({
          quote: quoteResult.quote,
          fromCoin,
        }),
        amount: balance,
        memo: quote.native.memo,
        sendMaxAmount: true,
      })
      fee = routerDepositFee === undefined || sendFee > routerDepositFee ? sendFee : routerDepositFee
      if (fee <= 0n) return { maxSwapable: 0n }

      return {
        maxSwapable: getMaxValue(balance, fee),
        estimatedNetworkFee: fee,
      }
    }

    const inFlightReserve =
      'general' in quote && quote.general.provider === 'jupiter' ? jupiterNativeSolInputReserveLamports : 0n

    return { maxSwapable: getMaxValue(balance, fee + inFlightReserve) }
  }

  private async getRecommendedMinimumInSourceBaseUnits({
    quoteResult,
    fromCoin,
    toCoin,
  }: {
    quoteResult: SwapQuoteBase
    fromCoin: AccountCoin
    toCoin: AccountCoin
  }): Promise<bigint | undefined> {
    const { quote } = quoteResult.quote
    if (!('native' in quote)) return undefined

    try {
      const recommended = BigInt(quote.native.recommended_min_amount_in || '0')
      if (recommended > 0n) {
        const converted = nativeSwapAmountToCoinBaseUnit(recommended, fromCoin)
        const nativeDecimals = getNativeSwapDecimals(fromCoin)
        if (fromCoin.decimals >= nativeDecimals) return converted

        const divisor = 10n ** BigInt(nativeDecimals - fromCoin.decimals)
        return recommended % divisor === 0n ? converted : converted + 1n
      }

      return (
        await getNativeSwapMinAmountIn({
          from: fromCoin,
          to: toCoin,
          swapChain: quote.native.swapChain,
        })
      )?.minAmountInBaseUnits
    } catch {
      return undefined
    }
  }

  private buildAccountCoin(
    chain: Chain,
    address: string,
    t: { ticker: string; decimals: number; contractAddress?: string }
  ): AccountCoin {
    return {
      chain,
      address,
      decimals: t.decimals,
      ticker: t.ticker,
      ...(t.contractAddress ? { id: t.contractAddress } : {}),
    }
  }

  /**
   * Resolve a token ref (symbol, well-known ticker, contract address or vault
   * token id) for the transaction paths. See `tokenRef.ts` — `balance()` uses
   * the same resolution so the two cannot disagree about what a ref means.
   */
  private resolveTokenInfo(chain: Chain, symbol?: string): ResolvedTokenInfo {
    return resolveTokenRef(chain, symbol, this.getTokens(chain))
  }

  private parseAmount(amount: string, decimals: number): bigint {
    const trimmed = amount?.trim()
    if (!trimmed) throw new VaultError(VaultErrorCode.InvalidAmount, 'Amount cannot be empty')
    let chainAmount: bigint
    try {
      chainAmount = toChainAmount(trimmed, decimals)
    } catch {
      throw new VaultError(VaultErrorCode.InvalidAmount, `Invalid amount: "${amount}"`)
    }
    if (chainAmount <= 0n) {
      throw new VaultError(VaultErrorCode.InvalidAmount, `Invalid amount: "${amount}"`)
    }
    return chainAmount
  }

  /** Same conversion as swap quote / prepare (`toChainAmount` → `parseUnits`); returns trimmed decimal string for quote/prepare. */
  private validateHumanSwapAmount(amount: string, decimals: number): string {
    const trimmed = amount?.trim()
    if (!trimmed) throw new VaultError(VaultErrorCode.InvalidAmount, 'Amount cannot be empty')
    let chainAmount: bigint
    try {
      chainAmount = toChainAmount(trimmed, decimals)
    } catch {
      throw new VaultError(VaultErrorCode.InvalidAmount, `Invalid amount: "${amount}"`)
    }
    if (chainAmount <= 0n) {
      throw new VaultError(VaultErrorCode.InvalidAmount, `Invalid amount: "${amount}"`)
    }
    return trimmed
  }

  /** Poll getTxStatus until confirmed or timeout. Used for approval tx before swap. */
  private async waitForConfirmation(
    chain: Chain,
    txHash: string,
    timeoutMs = 60_000,
    intervalMs = 3_000
  ): Promise<void> {
    const outcome = await pollTxStatusUntilFinal({
      chain,
      txHash,
      timeoutMs,
      intervalMs,
      getTxStatus: params => this.getTxStatus(params),
      shouldRetryError: error => !(error instanceof VaultError) || error.code === VaultErrorCode.NetworkError,
    })

    if (outcome.result?.status !== 'success' && !outcome.timedOut) {
      const status = outcome.result?.status ?? 'unknown'
      const outcomeLabel = status === 'error' ? 'failed' : status
      throw new VaultError(VaultErrorCode.BroadcastFailed, `Approval tx ${outcomeLabel}: ${txHash}`)
    }
    if (outcome.timedOut) {
      throw new VaultError(VaultErrorCode.Timeout, `Approval tx not confirmed within ${timeoutMs / 1000}s: ${txHash}`)
    }
  }

  private formatUnits(value: bigint, decimals: number): string {
    const str = value.toString().padStart(decimals + 1, '0')
    const whole = str.slice(0, -decimals || undefined)
    const fraction = decimals > 0 ? '.' + (str.slice(-decimals).replace(/0+$/, '') || '0') : ''
    return whole + fraction
  }
}
