import { Chain } from '@vultisig/core-chain/Chain'

import { DEFAULT_CHAINS } from '../../constants'
import { type CacheService } from '../../services/CacheService'
import { VaultError, VaultErrorCode } from '../VaultError'

const addressRequirementReasons: Partial<Record<Chain, string>> = {
  [Chain.QBTC]: 'Vault has no ML-DSA-65 public key (required for QBTC address derivation)',
}

/**
 * PreferencesService
 *
 * Manages user preferences for vault:
 * - Active chain list
 * - Fiat currency preference
 *
 * Handles validation, persistence, and event emission.
 */
export class PreferencesService {
  constructor(
    private cacheService: CacheService,
    private getUserChains: () => Chain[],
    private setUserChains: (chains: Chain[]) => void,
    private getCurrency: () => string,
    private setCurrencyValue: (currency: string) => void,
    private deriveAddresses: (chains: Chain[]) => Promise<void>,
    private getUnderivableChains: (chains: Chain[]) => Chain[],
    private saveVault: () => Promise<void>,
    private emitChainAdded: (data: { chain: Chain }) => void,
    private emitChainRemoved: (data: { chain: Chain }) => void
  ) {}

  // ===== CHAIN MANAGEMENT =====

  /**
   * Set user chains (replaces current list)
   *
   * @param chains Array of chains to set
   */
  async setChains(chains: Chain[]): Promise<void> {
    const currentChains = new Set(this.getUserChains())
    this.assertNewChainsDerivable(chains.filter(chain => !currentChains.has(chain)))

    // Pre-warm address caches before updating the preference list.
    await this.deriveAddresses(chains)

    // Only mutate state after validation succeeds
    this.setUserChains(chains)

    // Save preferences
    await this.saveVault()
  }

  /**
   * Add single chain to user's list
   *
   * @param chain Chain to add
   */
  async addChain(chain: Chain): Promise<void> {
    const currentChains = this.getUserChains()

    if (!currentChains.includes(chain)) {
      this.assertNewChainsDerivable([chain])

      // Pre-warm the address cache before updating the preference list.
      await this.deriveAddresses([chain])

      // Only mutate state after validation succeeds
      this.setUserChains([...currentChains, chain])

      await this.saveVault()

      // Emit chain added event
      this.emitChainAdded({ chain })
    }
  }

  private assertNewChainsDerivable(chains: Chain[]): void {
    const underivable = this.getUnderivableChains(chains)
    if (underivable.length === 0) return

    const chain = underivable[0]
    const reason = addressRequirementReasons[chain] ?? `Vault cannot derive an address for ${chain}`
    throw new VaultError(
      VaultErrorCode.AddressDerivationFailed,
      `Failed to derive address for ${chain}`,
      new Error(reason)
    )
  }

  /**
   * Remove single chain from user's list
   * Clears address cache for the chain
   *
   * @param chain Chain to remove
   */
  async removeChain(chain: Chain): Promise<void> {
    const currentChains = this.getUserChains()
    const chainExists = currentChains.includes(chain)

    if (chainExists) {
      const cacheKey = `address:${chain.toLowerCase()}`

      // Optimistically remove from list and clear cache
      this.setUserChains(currentChains.filter(c => c !== chain))
      this.cacheService.clear(cacheKey)

      try {
        // Attempt to persist changes
        await this.saveVault()

        // Emit chain removed event only after successful save
        this.emitChainRemoved({ chain })
      } catch (error) {
        // Rollback on failure to maintain consistency
        this.setUserChains(currentChains)
        // Note: Cache clear is not rolled back as it's a performance optimization
        // and clearing a non-existent entry is harmless
        throw error
      }
    }
  }

  /**
   * Get current user chains.
   * @returns Array of enabled chains for this vault
   */
  getChains(): Chain[] {
    return [...this.getUserChains()]
  }

  /**
   * Reset to default chains
   * Uses DEFAULT_CHAINS from ChainManager
   */
  async resetToDefaultChains(): Promise<void> {
    this.setUserChains(DEFAULT_CHAINS)
    await this.deriveAddresses(DEFAULT_CHAINS)
    await this.saveVault()
  }

  // ===== CURRENCY MANAGEMENT =====

  /**
   * Set vault fiat currency preference
   *
   * @param currency Currency code (e.g., 'usd', 'eur', 'gbp')
   */
  async setCurrency(currency: string): Promise<void> {
    this.setCurrencyValue(currency)
    await this.saveVault()
  }

  /**
   * Get vault fiat currency preference
   */
  getCurrencyPreference(): string {
    return this.getCurrency()
  }
}
