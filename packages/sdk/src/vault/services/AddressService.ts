import { Chain } from '@vultisig/core-chain/Chain'
import { defaultTonWalletVersion, type TonWalletVersion } from '@vultisig/core-chain/chains/ton/wallet'
import { deriveAddress } from '@vultisig/core-chain/publicKey/address/deriveAddress'
import { deriveQbtcAddress } from '@vultisig/core-chain/publicKey/address/deriveQbtcAddress'
import { getPublicKey } from '@vultisig/core-chain/publicKey/getPublicKey'
import { isMldsa65PublicKeyHex } from '@vultisig/core-mpc/mldsa/mldsaLevel'
import type { Vault as CoreVault } from '@vultisig/core-mpc/vault/Vault'

import type { WasmProvider } from '../../context/SdkContext'
import { CacheScope, type CacheService } from '../../services/CacheService'
import type { AddressFailure } from '../../types'
import { assertValidChain } from '../../utils/chainValidation'
import { VaultError, VaultErrorCode } from '../VaultError'

/**
 * AddressService
 *
 * Handles address derivation and caching for vault chains.
 * Uses CacheService with ADDRESS scope to persist WASM-derived addresses.
 */
export type GetAddressOptions = {
  /** TON only: which wallet contract to derive. Defaults to V4R2. */
  tonWalletVersion?: TonWalletVersion
}

export type AddressesDetailedResult = {
  addresses: Record<string, string>
  failures: AddressFailure[]
}

const addressRequirements: Partial<Record<Chain, (vaultData: CoreVault) => string | undefined>> = {
  [Chain.QBTC]: ({ publicKeyMldsa }) =>
    publicKeyMldsa && isMldsa65PublicKeyHex(publicKeyMldsa)
      ? undefined
      : 'Vault has no ML-DSA-65 public key (required for QBTC address derivation)',
}

function innermostErrorMessage(error: unknown): string {
  let current = error
  while (current instanceof VaultError && current.originalError) {
    current = current.originalError
  }
  return current instanceof Error ? current.message : String(current)
}

export class AddressService {
  private tonWalletVersion: TonWalletVersion = defaultTonWalletVersion

  constructor(
    private vaultData: CoreVault,
    private cacheService: CacheService,
    private wasmProvider: WasmProvider
  ) {}

  /**
   * The TON wallet contract this vault's account lives in. Every address lookup
   * that does not name a version — including the ones behind `send`, balances,
   * swaps and fee estimation — resolves to this account, so selecting W5 here is
   * what makes the whole vault act on the W5 account rather than only `address()`.
   */
  getTonWalletVersion(): TonWalletVersion {
    return this.tonWalletVersion
  }

  /** Selects which of the key's two TON accounts the vault acts on. Both stay cached under their own keys. */
  setTonWalletVersion(tonWalletVersion: TonWalletVersion): void {
    this.tonWalletVersion = tonWalletVersion
  }

  /** Return chains whose address key requirements are not met by this vault. */
  getUnderivableChains(chains: Chain[]): Chain[] {
    return chains.filter(chain => {
      const requirement = addressRequirements[chain]
      return requirement ? Boolean(requirement(this.vaultData)) : false
    })
  }

  /**
   * Get address for specified chain
   * Uses persistent caching for WASM-derived addresses. QBTC is derived directly.
   *
   * For TON, `options.tonWalletVersion` names a contract for this one lookup —
   * the way a migration screen shows the other account — without changing the
   * vault's selection; omitted, the lookup uses the selected contract (V4R2 unless
   * `setTonWalletVersion` said otherwise). Each contract's address is cached under
   * its own key so the two never alias.
   */
  async getAddress(chain: Chain, options: GetAddressOptions = {}): Promise<string> {
    assertValidChain(chain)
    const requirementError = addressRequirements[chain]?.(this.vaultData)
    if (requirementError) {
      throw new VaultError(
        VaultErrorCode.AddressDerivationFailed,
        `Failed to derive address for ${chain}`,
        new Error(requirementError)
      )
    }
    const tonWalletVersion = chain === Chain.Ton ? (options.tonWalletVersion ?? this.tonWalletVersion) : undefined
    const cacheKey =
      tonWalletVersion && tonWalletVersion !== defaultTonWalletVersion
        ? `${chain.toLowerCase()}:${tonWalletVersion}`
        : chain.toLowerCase()
    const derive = async () => {
      try {
        if (chain === Chain.QBTC) {
          return deriveQbtcAddress(this.vaultData.publicKeyMldsa!)
        }

        const walletCore = await this.wasmProvider.getWalletCore()

        const publicKey = getPublicKey({
          chain,
          walletCore,
          publicKeys: this.vaultData.publicKeys,
          hexChainCode: this.vaultData.hexChainCode,
          chainPublicKeys: this.vaultData.chainPublicKeys,
        })

        return deriveAddress({
          chain,
          publicKey,
          walletCore,
          tonWalletVersion,
        })
      } catch (error) {
        throw new VaultError(
          VaultErrorCode.AddressDerivationFailed,
          `Failed to derive address for ${chain}`,
          error as Error
        )
      }
    }

    // QBTC uses a single hash and its derivation changed with ML-DSA-65.
    // Always use the current key and derivation instead of a persisted address.
    return chain === Chain.QBTC ? derive() : this.cacheService.getOrComputeScoped(cacheKey, CacheScope.ADDRESS, derive)
  }

  /**
   * Get addresses for multiple chains
   */
  async getAddresses(chains?: Chain[]): Promise<Record<string, string>> {
    const result = await this.getAddressesDetailed(chains)
    result.failures.forEach(({ chain, error }) => {
      console.warn(`Failed to derive address for ${chain}: ${error}`)
    })
    return result.addresses
  }

  /** Get addresses while retaining a concise failure for each chain that could not be derived. */
  async getAddressesDetailed(chains?: Chain[]): Promise<AddressesDetailedResult> {
    if (!chains || chains.length === 0) {
      return { addresses: {}, failures: [] }
    }

    const results = await Promise.all(
      chains.map(async chain => {
        try {
          return { success: true as const, chain, address: await this.getAddress(chain) }
        } catch (error) {
          const failure: AddressFailure = {
            chain,
            code: error instanceof VaultError ? error.code : 'UNKNOWN',
            error: innermostErrorMessage(error),
          }
          return { success: false as const, failure }
        }
      })
    )

    const addresses: Record<string, string> = {}
    const failures: AddressFailure[] = []
    results.forEach(result => {
      if (result.success) {
        addresses[result.chain] = result.address
      } else {
        failures.push(result.failure)
      }
    })

    return { addresses, failures }
  }
}
