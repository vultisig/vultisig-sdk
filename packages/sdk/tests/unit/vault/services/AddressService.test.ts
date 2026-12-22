import { Chain } from '@vultisig/core-chain/Chain'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CacheScope, CacheService } from '@/services/CacheService'
import { MemoryStorage } from '@/storage/MemoryStorage'
import { AddressService } from '@/vault/services/AddressService'
import { VaultErrorCode } from '@/vault/VaultError'

const { mockDeriveAddress, mockDeriveQbtc, mockGetPublicKey } = vi.hoisted(() => ({
  mockGetPublicKey: vi.fn(),
  mockDeriveAddress: vi.fn(),
  mockDeriveQbtc: vi.fn(),
}))

const mldsa65PublicKey = 'ab'.repeat(1952)

vi.mock('@vultisig/core-chain/publicKey/getPublicKey', () => ({
  getPublicKey: mockGetPublicKey,
}))
vi.mock('@vultisig/core-chain/publicKey/address/deriveAddress', () => ({
  deriveAddress: mockDeriveAddress,
}))
vi.mock('@vultisig/core-chain/publicKey/address/deriveQbtcAddress', () => ({
  deriveQbtcAddress: mockDeriveQbtc,
}))

describe('AddressService', () => {
  const walletCore = { __wc: true }
  let cache: CacheService
  let storage: MemoryStorage

  const baseVault = {
    publicKeys: { ecdsa: '02abc', eddsa: 'ed' },
    hexChainCode: 'deadbeef',
    chainPublicKeys: [],
    publicKeyMldsa: undefined as string | undefined,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    storage = new MemoryStorage()
    cache = new CacheService(storage, 'vault-1', {})
    mockGetPublicKey.mockReturnValue({ pk: true })
    mockDeriveAddress.mockReturnValue('0xderived')
    mockDeriveQbtc.mockReturnValue('qbtc1addr')
  })

  const wasmProvider = {
    getWalletCore: vi.fn().mockResolvedValue(walletCore),
  }

  it('getAddress derives via WASM path and caches', async () => {
    const service = new AddressService(baseVault as never, cache, wasmProvider)

    await expect(service.getAddress(Chain.Ethereum)).resolves.toBe('0xderived')
    await expect(service.getAddress(Chain.Ethereum)).resolves.toBe('0xderived')

    expect(mockGetPublicKey).toHaveBeenCalledTimes(1)
    expect(mockDeriveAddress).toHaveBeenCalledTimes(1)
    expect(wasmProvider.getWalletCore).toHaveBeenCalledTimes(1)
  })

  it('getAddress uses deriveQbtcAddress when chain is QBTC', async () => {
    const service = new AddressService({ ...baseVault, publicKeyMldsa: mldsa65PublicKey } as never, cache, wasmProvider)

    await expect(service.getAddress(Chain.QBTC)).resolves.toBe('qbtc1addr')
    expect(mockDeriveQbtc).toHaveBeenCalledWith(mldsa65PublicKey)
    expect(mockGetPublicKey).not.toHaveBeenCalled()
    expect(await storage.get('cache:vault-1:address:qbtc')).toBeNull()
  })

  it('ignores stale persisted and in-memory QBTC addresses', async () => {
    const service = new AddressService({ ...baseVault, publicKeyMldsa: mldsa65PublicKey } as never, cache, wasmProvider)
    await storage.set('cache:vault-1:address:qbtc', 'qbtc1legacy')
    await expect(service.getAddress(Chain.QBTC)).resolves.toBe('qbtc1addr')

    await cache.setScoped('qbtc', CacheScope.ADDRESS, 'qbtc1legacy')
    await expect(service.getAddress(Chain.QBTC)).resolves.toBe('qbtc1addr')

    expect(mockDeriveQbtc).toHaveBeenCalledTimes(2)
  })

  it.each([undefined, 'cd'.repeat(1312), 'ef'.repeat(2592), 'zz'.repeat(1952)])(
    'rejects QBTC addresses without a valid ML-DSA-65 key (%#)',
    async publicKeyMldsa => {
      const service = new AddressService({ ...baseVault, publicKeyMldsa } as never, cache, wasmProvider)
      await cache.setScoped('qbtc', CacheScope.ADDRESS, 'qbtc1legacy')

      await expect(service.getAddress(Chain.QBTC)).rejects.toMatchObject({
        code: VaultErrorCode.AddressDerivationFailed,
        originalError: { message: 'Vault has no ML-DSA-65 public key (required for QBTC address derivation)' },
      })
      expect(service.getUnderivableChains([Chain.Ethereum, Chain.QBTC])).toEqual([Chain.QBTC])
      expect(mockDeriveQbtc).not.toHaveBeenCalled()
    }
  )

  it('getUnderivableChains permits QBTC with an ML-DSA-65 key', () => {
    const withMldsa = new AddressService(
      { ...baseVault, publicKeyMldsa: mldsa65PublicKey } as never,
      cache,
      wasmProvider
    )

    expect(withMldsa.getUnderivableChains([Chain.Ethereum, Chain.QBTC])).toEqual([])
  })

  it('getAddress wraps derivation failures in VaultError', async () => {
    mockDeriveAddress.mockImplementation(() => {
      throw new Error('boom')
    })
    const service = new AddressService(baseVault as never, cache, wasmProvider)

    await expect(service.getAddress(Chain.Polygon)).rejects.toMatchObject({
      code: VaultErrorCode.AddressDerivationFailed,
      message: expect.stringContaining('Polygon'),
    })
  })

  it('getAddresses returns empty object when chains omitted or empty', async () => {
    const service = new AddressService(baseVault as never, cache, wasmProvider)
    await expect(service.getAddresses()).resolves.toEqual({})
    await expect(service.getAddresses([])).resolves.toEqual({})
  })

  it('getAddresses skips chains that fail derivation', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockDeriveAddress.mockImplementation(() => {
      throw new Error('fail')
    })
    const service = new AddressService(baseVault as never, cache, wasmProvider)

    const out = await service.getAddresses([Chain.Ethereum, Chain.Bitcoin])
    expect(out).toEqual({})
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('getAddressesDetailed returns successful addresses and the innermost QBTC failure', async () => {
    const service = new AddressService(baseVault as never, cache, wasmProvider)

    await expect(service.getAddressesDetailed([Chain.Ethereum, Chain.QBTC])).resolves.toEqual({
      addresses: { Ethereum: '0xderived' },
      failures: [
        {
          chain: Chain.QBTC,
          code: VaultErrorCode.AddressDerivationFailed,
          error: 'Vault has no ML-DSA-65 public key (required for QBTC address derivation)',
        },
      ],
    })
  })

  it('getAddresses warns once per failure with a message only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const service = new AddressService(baseVault as never, cache, wasmProvider)

    await expect(service.getAddresses([Chain.Ethereum, Chain.QBTC])).resolves.toEqual({ Ethereum: '0xderived' })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      'Failed to derive address for QBTC: Vault has no ML-DSA-65 public key (required for QBTC address derivation)'
    )
    expect(warn.mock.calls.flat().some(value => value instanceof Error)).toBe(false)
  })

  it('getAddresses merges successful chains', async () => {
    const service = new AddressService(baseVault as never, cache, wasmProvider)
    const out = await service.getAddresses([Chain.Ethereum, Chain.Bitcoin])
    expect(out.Ethereum).toBe('0xderived')
    expect(out.Bitcoin).toBe('0xderived')
  })

  // TON is the one chain with two wallet contracts per key. The vault acts on
  // one selected account; a per-call version only previews the other.
  describe('AddressService — TON wallet contract selection', () => {
    const tonVersionOf = (call: number) => mockDeriveAddress.mock.calls[call]?.[0]?.tonWalletVersion

    it('derives V4R2 by default, the account every existing vault uses', async () => {
      const service = new AddressService(baseVault as never, cache, wasmProvider)

      await service.getAddress(Chain.Ton)

      expect(service.getTonWalletVersion()).toBe('v4r2')
      expect(tonVersionOf(0)).toBe('v4r2')
    })

    it('moves every un-versioned lookup to W5 once selected, and caches each account separately', async () => {
      mockDeriveAddress.mockImplementation(({ tonWalletVersion }) => `ton-${tonWalletVersion}`)
      const service = new AddressService(baseVault as never, cache, wasmProvider)

      await expect(service.getAddress(Chain.Ton)).resolves.toBe('ton-v4r2')
      service.setTonWalletVersion('v5r1')
      await expect(service.getAddress(Chain.Ton)).resolves.toBe('ton-v5r1')
      service.setTonWalletVersion('v4r2')
      await expect(service.getAddress(Chain.Ton)).resolves.toBe('ton-v4r2')

      // Two derivations, one per contract; switching back served the cache.
      expect(mockDeriveAddress).toHaveBeenCalledTimes(2)
    })

    it('lets a single lookup preview the other account without changing the selection', async () => {
      mockDeriveAddress.mockImplementation(({ tonWalletVersion }) => `ton-${tonWalletVersion}`)
      const service = new AddressService(baseVault as never, cache, wasmProvider)

      await expect(service.getAddress(Chain.Ton, { tonWalletVersion: 'v5r1' })).resolves.toBe('ton-v5r1')
      expect(service.getTonWalletVersion()).toBe('v4r2')
      await expect(service.getAddress(Chain.Ton)).resolves.toBe('ton-v4r2')
    })

    it('never passes a TON wallet version for another chain', async () => {
      const service = new AddressService(baseVault as never, cache, wasmProvider)
      service.setTonWalletVersion('v5r1')

      await service.getAddress(Chain.Ethereum)

      expect(tonVersionOf(0)).toBeUndefined()
    })
  })
})
