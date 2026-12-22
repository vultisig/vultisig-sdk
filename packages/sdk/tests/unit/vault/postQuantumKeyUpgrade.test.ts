/**
 * FastVault.addPostQuantumKeys on a vault that holds only a legacy ML-DSA-44 key:
 * the vault generates an ML-DSA-65 key, keeps the old key in its backup, and
 * derives its QBTC address again from the new key.
 */
import { fromBinary } from '@bufbuild/protobuf'
import { Chain } from '@vultisig/core-chain/Chain'
import { deriveQbtcAddress } from '@vultisig/core-chain/publicKey/address/deriveQbtcAddress'
import { fromCommVault } from '@vultisig/core-mpc/types/utils/commVault'
import { VaultSchema } from '@vultisig/core-mpc/types/vultisig/vault/v1/vault_pb'
import { vaultContainerFromString } from '@vultisig/core-mpc/vault/utils/vaultContainerFromString'
import type { Vault as CoreVault } from '@vultisig/core-mpc/vault/Vault'
import { decryptVaultBackupWithPassword } from '@vultisig/lib-utils/encryption/vaultBackup/decryptVaultBackupWithPassword'
import { fromBase64 } from '@vultisig/lib-utils/fromBase64'
import { describe, expect, it, vi } from 'vitest'

import { createSdkContext } from '../../../src/context/SdkContextBuilder'
import { CacheScope, type CacheService } from '../../../src/services/CacheService'
import { FastSigningService } from '../../../src/services/FastSigningService'
import { MemoryStorage } from '../../../src/storage/MemoryStorage'
import type { VaultData } from '../../../src/types'
import { createVaultBackup } from '../../../src/utils/export'
import { FastVault } from '../../../src/vault/FastVault'
import { VaultError, VaultErrorCode } from '../../../src/vault/VaultError'

const password = 'vault-password'
const mldsa44PublicKey = 'cd'.repeat(1312)
const mldsa65PublicKey = 'ab'.repeat(1952)

const baseCoreVault: CoreVault = {
  name: 'PQ upgrade',
  publicKeys: { ecdsa: 'ecdsa-pub', eddsa: 'eddsa-pub' },
  signers: ['device-1', 'Server-1'],
  hexChainCode: 'chain-code',
  keyShares: { ecdsa: 'ecdsa-share', eddsa: 'eddsa-share' },
  localPartyId: 'device-1',
  libType: 'DKLS',
  isBackedUp: true,
  order: 0,
}

type MakeFastVaultInput = {
  publicKeyMldsa: string
  keyShareMldsa: string
}

const makeFastVault = async ({ publicKeyMldsa, keyShareMldsa }: MakeFastVaultInput) => {
  const storage = new MemoryStorage()
  const context = createSdkContext({
    storage,
    serverEndpoints: { fastVault: 'https://example.invalid/vault', messageRelay: 'https://example.invalid/router' },
    defaultChains: [Chain.QBTC],
    defaultCurrency: 'USD',
  })
  const coreVault: CoreVault = { ...baseCoreVault, publicKeyMldsa, keyShareMldsa }
  const now = Date.now()
  const vaultData: VaultData = {
    publicKeys: coreVault.publicKeys,
    hexChainCode: coreVault.hexChainCode,
    signers: coreVault.signers,
    localPartyId: coreVault.localPartyId,
    createdAt: now,
    libType: coreVault.libType,
    isEncrypted: false,
    type: 'fast',
    id: coreVault.publicKeys.ecdsa,
    name: coreVault.name,
    isBackedUp: true,
    order: 0,
    lastModified: now,
    currency: 'usd',
    chains: [Chain.QBTC],
    tokens: {},
    publicKeyMldsa,
    keyShareMldsa,
    vultFileContent: await createVaultBackup(coreVault),
  }

  await storage.set(`vault:${vaultData.id}`, vaultData)

  const vault = FastVault.fromStorage(vaultData, new FastSigningService(context.serverManager, context.wasmProvider), {
    storage: context.storage,
    config: context.config,
    serverManager: context.serverManager,
    passwordCache: context.passwordCache,
    wasmProvider: context.wasmProvider,
    pushNotificationService: context.pushNotificationService,
  })

  return { vault, serverManager: context.serverManager, storage }
}

const readBackup = (vault: FastVault): CoreVault => {
  const container = vaultContainerFromString(vault.data.vultFileContent.trim())
  const vaultBase64 = container.isEncrypted
    ? Buffer.from(decryptVaultBackupWithPassword(password, fromBase64(container.vault))).toString('base64')
    : container.vault
  return fromCommVault(fromBinary(VaultSchema, fromBase64(vaultBase64)))
}

const coreVaultOf = (vault: FastVault): CoreVault => (vault as unknown as { coreVault: CoreVault }).coreVault

describe('FastVault.addPostQuantumKeys', () => {
  it('upgrades a vault holding only an ML-DSA-44 key to ML-DSA-65', async () => {
    const { vault, serverManager } = await makeFastVault({
      publicKeyMldsa: mldsa44PublicKey,
      keyShareMldsa: 'mldsa44-share',
    })
    await expect(vault.address(Chain.QBTC)).rejects.toMatchObject({ code: VaultErrorCode.AddressDerivationFailed })
    expect(vault.getUnderivableChains([Chain.QBTC])).toEqual([Chain.QBTC])

    const keygen = vi
      .spyOn(serverManager, 'addPostQuantumKeysToFastVault')
      .mockResolvedValue({ publicKey: mldsa65PublicKey, keyshare: 'mldsa65-share' })

    await vault.addPostQuantumKeys({ email: 'user@example.com', password })

    expect(keygen).toHaveBeenCalledOnce()
    expect(vault.publicKeyMldsa).toBe(mldsa65PublicKey)

    const core = coreVaultOf(vault)
    expect(core.keyShareMldsa).toBe('mldsa65-share')
    expect(core.legacyMldsa44).toEqual({ publicKey: mldsa44PublicKey, keyShare: 'mldsa44-share' })

    const backup = readBackup(vault)
    expect(backup.publicKeyMldsa).toBe(mldsa65PublicKey)
    expect(backup.keyShareMldsa).toBe('mldsa65-share')
    expect(backup.legacyMldsa44).toEqual({ publicKey: mldsa44PublicKey, keyShare: 'mldsa44-share' })
  })

  it('derives the QBTC address from the new key and discards stale balances after upgrading', async () => {
    const { vault, serverManager, storage } = await makeFastVault({
      publicKeyMldsa: mldsa44PublicKey,
      keyShareMldsa: 'mldsa44-share',
    })
    const legacyAddress = deriveQbtcAddress(mldsa44PublicKey)
    await storage.set(`cache:${vault.id}:address:qbtc`, legacyAddress)
    const cache = (vault as unknown as { cacheService: CacheService }).cacheService
    await cache.setScoped('qbtc:native', CacheScope.BALANCE, { amount: '100' })
    vi.spyOn(serverManager, 'addPostQuantumKeysToFastVault').mockResolvedValue({
      publicKey: mldsa65PublicKey,
      keyshare: 'mldsa65-share',
    })

    await vault.addPostQuantumKeys({ email: 'user@example.com', password })

    const address = await vault.address(Chain.QBTC)
    expect(address).toBe(deriveQbtcAddress(mldsa65PublicKey))
    expect(address).not.toBe(legacyAddress)
    expect(vault.getUnderivableChains([Chain.QBTC])).toEqual([])
    expect(cache.getScoped('qbtc:native', CacheScope.BALANCE)).toBeNull()
  })

  it('refuses a vault that already has an ML-DSA-65 key', async () => {
    const { vault, serverManager } = await makeFastVault({
      publicKeyMldsa: mldsa65PublicKey,
      keyShareMldsa: 'mldsa65-share',
    })
    const keygen = vi.spyOn(serverManager, 'addPostQuantumKeysToFastVault')

    await expect(vault.addPostQuantumKeys({ email: 'user@example.com', password })).rejects.toBeInstanceOf(VaultError)
    expect(keygen).not.toHaveBeenCalled()
  })

  it('refuses a keygen result that is not a 1952-byte ML-DSA-65 key and keeps the old key', async () => {
    const { vault, serverManager } = await makeFastVault({
      publicKeyMldsa: mldsa44PublicKey,
      keyShareMldsa: 'mldsa44-share',
    })
    const backupBefore = vault.data.vultFileContent
    vi.spyOn(serverManager, 'addPostQuantumKeysToFastVault').mockResolvedValue({
      publicKey: 'ef'.repeat(1312),
      keyshare: 'wrong-level-share',
    })

    await expect(vault.addPostQuantumKeys({ email: 'user@example.com', password })).rejects.toThrow(
      /1952-byte ML-DSA-65 public key/
    )
    expect(vault.publicKeyMldsa).toBe(mldsa44PublicKey)
    expect(coreVaultOf(vault).legacyMldsa44).toBeUndefined()
    expect(vault.data.vultFileContent).toBe(backupBefore)
  })
})
