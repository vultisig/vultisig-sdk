import { fromBinary } from '@bufbuild/protobuf'
import { Chain } from '@vultisig/core-chain/Chain'
import { fromCommVault } from '@vultisig/core-mpc/types/utils/commVault'
import { VaultSchema } from '@vultisig/core-mpc/types/vultisig/vault/v1/vault_pb'
import { vaultContainerFromString } from '@vultisig/core-mpc/vault/utils/vaultContainerFromString'
import { Vault as CoreVault } from '@vultisig/core-mpc/vault/Vault'
import { decryptVaultBackupWithPassword } from '@vultisig/lib-utils/encryption/vaultBackup/decryptVaultBackupWithPassword'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureWasm } from '../../../src/context/wasmRuntime'
import { FastSigningService } from '../../../src/services/FastSigningService'
import { RelaySigningService } from '../../../src/services/RelaySigningService'
import { MemoryStorage } from '../../../src/storage/MemoryStorage'
import type { Storage } from '../../../src/storage/types'
import type { VaultData } from '../../../src/types'
import { createVaultBackup } from '../../../src/utils/export'
import type { FastVault } from '../../../src/vault/FastVault'
import type { VaultBase } from '../../../src/vault/VaultBase'
import { Vultisig } from '../../../src/Vultisig'

const PASSWORD = 'pass123'
const ECDSA_PUB = '021111111111111111111111111111111111111111111111111111111111111111'
const MLDSA_SHARE = 'SECRET-MLDSA-SHARE'
const CHAIN_SHARE = 'SECRET-CHAIN-SHARE'
const ECDSA_SHARE = 'SECRET-ECDSA-SHARE'
const EDDSA_SHARE = 'SECRET-EDDSA-SHARE'
const SECRETS = [MLDSA_SHARE, CHAIN_SHARE, ECDSA_SHARE, EDDSA_SHARE]
const TEST_TIMEOUT_MS = 120_000

const FAST_SIGNERS = ['device-1', 'Server-1']
const SECURE_SIGNERS = ['device-1', 'device-2']

type KeyMaterial = Pick<CoreVault, 'keyShares' | 'keyShareMldsa' | 'chainKeyShares'>

const buildCoreVault = (signers: string[], withMldsa = true): CoreVault => ({
  name: 'IsolationFixture',
  localPartyId: 'device-1',
  signers,
  publicKeys: { ecdsa: ECDSA_PUB, eddsa: '22'.repeat(32) },
  hexChainCode: '00'.repeat(32),
  keyShares: { ecdsa: ECDSA_SHARE, eddsa: EDDSA_SHARE },
  libType: 'DKLS',
  isBackedUp: true,
  order: 0,
  chainPublicKeys: { [Chain.Ethereum]: 'chain-eth-pub' },
  chainKeyShares: { [Chain.Ethereum]: CHAIN_SHARE },
  ...(withMldsa ? { publicKeyMldsa: 'mldsa-pub', keyShareMldsa: MLDSA_SHARE } : {}),
})

const keyMaterial = (vault: VaultBase): KeyMaterial => {
  const { keyShares, keyShareMldsa, chainKeyShares } = (vault as unknown as { coreVault: CoreVault }).coreVault
  return { keyShares, keyShareMldsa, chainKeyShares }
}

const storedRecord = async (storage: MemoryStorage): Promise<VaultData> => {
  const record = await storage.get<VaultData>(`vault:${ECDSA_PUB}`)
  if (!record) throw new Error('vault record missing')
  return record
}

const expectNoSecrets = (value: unknown): void => {
  const serialized = JSON.stringify(value)
  for (const secret of SECRETS) {
    expect(serialized).not.toContain(secret)
  }
}

const expectAllSharesLoaded = (vault: VaultBase, withMldsa = true): void => {
  expect(keyMaterial(vault)).toEqual({
    keyShares: { ecdsa: ECDSA_SHARE, eddsa: EDDSA_SHARE },
    keyShareMldsa: withMldsa ? MLDSA_SHARE : undefined,
    chainKeyShares: { [Chain.Ethereum]: CHAIN_SHARE },
  })
}

const expectNoSharesLoaded = (vault: VaultBase): void => {
  expect(keyMaterial(vault)).toEqual({
    keyShares: { ecdsa: '', eddsa: '' },
    keyShareMldsa: undefined,
    chainKeyShares: undefined,
  })
}

const decodeExport = (data: string): CoreVault => {
  const container = vaultContainerFromString(data)
  const inner = decryptVaultBackupWithPassword(PASSWORD, Buffer.from(container.vault, 'base64'))
  return fromCommVault(fromBinary(VaultSchema, inner))
}

const newSdk = (storage: Storage): Vultisig => new Vultisig({ storage, onPasswordRequired: async () => PASSWORD })

const withoutCompareAndSet = (storage: MemoryStorage): Storage => ({
  get: key => storage.get(key),
  set: (key, value) => storage.set(key, value),
  remove: key => storage.remove(key),
  list: () => storage.list(),
  clear: () => storage.clear(),
})

const loadVault = async (storage: Storage): Promise<VaultBase> => {
  const sdk = newSdk(storage)
  await sdk.initialize()
  const vault = await sdk.getVaultById(ECDSA_PUB)
  if (!vault) throw new Error('vault not loaded')
  return vault
}

const expectFileHoldsAllShares = (vultFileContent: string): void => {
  const vault = decodeExport(vultFileContent)
  expect(vault.keyShares).toEqual({ ecdsa: ECDSA_SHARE, eddsa: EDDSA_SHARE })
  expect(vault.publicKeyMldsa).toBe('mldsa-pub')
  expect(vault.keyShareMldsa).toBe(MLDSA_SHARE)
  expect(vault.chainPublicKeys).toEqual({ [Chain.Ethereum]: 'chain-eth-pub' })
  expect(vault.chainKeyShares).toEqual({ [Chain.Ethereum]: CHAIN_SHARE })
}

const importEncrypted = async (signers: string[], withMldsa = true) => {
  const storage = new MemoryStorage()
  const sdk = newSdk(storage)
  await sdk.initialize()
  const content = await createVaultBackup(buildCoreVault(signers, withMldsa), PASSWORD)
  const vault = await sdk.importVault(content, PASSWORD)
  return { storage, vault }
}

/**
 * A record as older SDKs left a KeyImport vault after a post-quantum upgrade: the encrypted vault
 * file lacks the per-chain key, which survives only as plaintext next to it.
 */
const writeHistoricalRecord = async (signers: string[], withMldsa = true) => {
  const { storage } = await importEncrypted(signers, withMldsa)
  const imported = await storedRecord(storage)
  const fileWithoutChainKey = await createVaultBackup(
    { ...buildCoreVault(signers, withMldsa), chainPublicKeys: undefined, chainKeyShares: undefined },
    PASSWORD
  )
  const record: VaultData = {
    ...imported,
    revision: (imported.revision ?? 0) + 1,
    vultFileContent: fileWithoutChainKey,
    chainPublicKeys: { [Chain.Ethereum]: 'chain-eth-pub' },
    chainKeyShares: { [Chain.Ethereum]: CHAIN_SHARE },
    ...(withMldsa ? { publicKeyMldsa: 'mldsa-pub', keyShareMldsa: MLDSA_SHARE } : {}),
  }
  await storage.set(`vault:${ECDSA_PUB}`, record)
  expect(decodeExport(fileWithoutChainKey).chainKeyShares).toBeUndefined()
  return { storage, record }
}

const stubPostQuantumCeremony = (vault: FastVault) => {
  const serverManager = (vault as unknown as { context: { serverManager: object } }).context.serverManager
  let release!: () => void
  const started = new Promise<void>(resolve => {
    release = resolve
  })
  let finish!: (result: { publicKey: string; keyshare: string }) => void
  const result = new Promise<{ publicKey: string; keyshare: string }>(resolve => {
    finish = resolve
  })
  const ceremony = vi.fn(async () => {
    release()
    return result
  })
  Object.assign(serverManager, { addPostQuantumKeysToFastVault: ceremony })
  return { ceremony, started, finish: () => finish({ publicKey: 'mldsa-pub', keyshare: MLDSA_SHARE }) }
}

describe.each([
  ['fast', FAST_SIGNERS],
  ['secure', SECURE_SIGNERS],
] as const)('encrypted %s vault key-share isolation', (_, signers) => {
  beforeEach(() => {
    configureWasm(async () => ({}))
  })

  it(
    'never persists ML-DSA or per-chain shares outside the encrypted vault file',
    async () => {
      const { storage, vault } = await importEncrypted(signers)

      const record = await storedRecord(storage)
      expect(record.isEncrypted).toBe(true)
      expectNoSecrets(record)
      expectNoSecrets(vault.data)

      vault.lock()
      await vault.unlock(PASSWORD)
      expectAllSharesLoaded(vault)

      const exported = decodeExport((await vault.export(PASSWORD)).data)
      expect(exported.keyShareMldsa).toBe(MLDSA_SHARE)
      expect(exported.chainKeyShares).toEqual({
        [Chain.Ethereum]: CHAIN_SHARE,
      })
    },
    TEST_TIMEOUT_MS
  )

  it(
    'keeps a fresh pending record free of plaintext shares',
    async () => {
      const { storage, vault } = await importEncrypted(signers)

      await vault.savePending()
      const pending = await storage.get<VaultData>(`pending:${ECDSA_PUB}`)
      expect(pending?.vultFileContent).toBeTruthy()
      expectNoSecrets(pending)
    },
    TEST_TIMEOUT_MS
  )

  it(
    'leaves a historical record untouched on load and seals its plaintext shares on authenticated unlock',
    async () => {
      const { storage, record } = await writeHistoricalRecord(signers)

      const vault = await loadVault(storage)
      expect(await storedRecord(storage)).toEqual(record)
      expectNoSharesLoaded(vault)

      await vault.unlock(PASSWORD)
      expectAllSharesLoaded(vault)
      const sealed = await storedRecord(storage)
      expectNoSecrets(sealed)
      expect(sealed.revision).toBe((record.revision ?? 0) + 1)
      expect(sealed.chainPublicKeys).toEqual(record.chainPublicKeys)
      expectFileHoldsAllShares(sealed.vultFileContent)
      expectNoSecrets(vault.data)

      vault.lock()
      expectNoSharesLoaded(vault)
      const reloaded = await loadVault(storage)
      await reloaded.unlock(PASSWORD)
      expectAllSharesLoaded(reloaded)
      expectFileHoldsAllShares((await reloaded.export(PASSWORD)).data)
    },
    TEST_TIMEOUT_MS
  )

  it(
    'leaves a historical record untouched when unlock fails',
    async () => {
      const { storage, record } = await writeHistoricalRecord(signers)

      const vault = await loadVault(storage)
      await expect(vault.unlock('wrong-password')).rejects.toThrow()
      expectNoSharesLoaded(vault)
      expect(await storedRecord(storage)).toEqual(record)
    },
    TEST_TIMEOUT_MS
  )

  it(
    'seals a historical record through a storage adapter without compareAndSet',
    async () => {
      const { storage, record } = await writeHistoricalRecord(signers)

      const vault = await loadVault(withoutCompareAndSet(storage))
      expect(await storedRecord(storage)).toEqual(record)

      await vault.unlock(PASSWORD)
      const sealed = await storedRecord(storage)
      expectNoSecrets(sealed)
      expectFileHoldsAllShares(sealed.vultFileContent)
    },
    TEST_TIMEOUT_MS
  )

  it(
    'restores the per-chain public key from the vault file after reload, through signing and export',
    async () => {
      const { storage } = await importEncrypted(signers)
      const vault = await loadVault(storage)
      const signature = { signature: 'sentinel' } as never
      const dispatched: CoreVault[] = []
      const capture = async (runtime: CoreVault) => {
        dispatched.push({ ...runtime })
        return signature
      }
      const spy =
        signers === FAST_SIGNERS
          ? vi.spyOn(FastSigningService.prototype, 'signBytesWithServer').mockImplementation(capture)
          : vi.spyOn(RelaySigningService.prototype, 'signBytesWithRelay').mockImplementation(capture)

      try {
        expect(await vault.signBytes({ chain: Chain.Ethereum, data: '12'.repeat(32) })).toBe(signature)
      } finally {
        spy.mockRestore()
      }
      expect(dispatched).toHaveLength(1)
      expect(dispatched[0].chainPublicKeys).toEqual({ [Chain.Ethereum]: 'chain-eth-pub' })
      expect(dispatched[0].chainKeyShares).toEqual({ [Chain.Ethereum]: CHAIN_SHARE })
      expectFileHoldsAllShares((await vault.export(PASSWORD)).data)
    },
    TEST_TIMEOUT_MS
  )

  it(
    'seals plaintext shares a merged save picks up from a newer record while unlocked',
    async () => {
      const { storage, vault } = await importEncrypted(signers)
      const current = await storedRecord(storage)
      await storage.set(`vault:${ECDSA_PUB}`, {
        ...current,
        revision: (current.revision ?? 0) + 1,
        name: 'Renamed elsewhere',
        keyShareMldsa: MLDSA_SHARE,
        chainKeyShares: { [Chain.Ethereum]: CHAIN_SHARE },
      })

      await vault.save({ conflictStrategy: 'merge-metadata' })
      const merged = await storedRecord(storage)
      expect(merged.name).toBe('Renamed elsewhere')
      expectNoSecrets(merged)
      expectFileHoldsAllShares(merged.vultFileContent)
      expectNoSecrets(vault.data)
    },
    TEST_TIMEOUT_MS
  )

  it(
    'keeps unverifiable plaintext shares through a merged save while locked, then seals them on unlock',
    async () => {
      const { storage, vault } = await importEncrypted(signers)
      const current = await storedRecord(storage)
      await storage.set(`vault:${ECDSA_PUB}`, {
        ...current,
        revision: (current.revision ?? 0) + 1,
        name: 'Renamed elsewhere',
        keyShareMldsa: MLDSA_SHARE,
        chainKeyShares: { [Chain.Ethereum]: CHAIN_SHARE },
      })

      vault.lock()
      await vault.save({ conflictStrategy: 'merge-metadata' })
      const merged = await storedRecord(storage)
      expect(merged.name).toBe('Renamed elsewhere')
      expect(merged.keyShareMldsa).toBe(MLDSA_SHARE)
      expect(merged.chainKeyShares).toEqual({ [Chain.Ethereum]: CHAIN_SHARE })
      expectNoSharesLoaded(vault)

      await vault.unlock(PASSWORD)
      const sealed = await storedRecord(storage)
      expectNoSecrets(sealed)
      expectFileHoldsAllShares(sealed.vultFileContent)
    },
    TEST_TIMEOUT_MS
  )

  it(
    'clears every key share from memory on lock, even after a runtime sync, and restores them on unlock',
    async () => {
      const { vault } = await importEncrypted(signers)
      expectAllSharesLoaded(vault)

      vault.lock()
      expectNoSharesLoaded(vault)
      expectNoSecrets(vault.data)

      await vault.rename('Renamed fixture')
      expectNoSharesLoaded(vault)
      expectNoSecrets(vault.data)

      await vault.unlock(PASSWORD)
      expectAllSharesLoaded(vault)
    },
    TEST_TIMEOUT_MS
  )

  it(
    'keeps loaded shares in memory across a save while unlocked',
    async () => {
      const { vault } = await importEncrypted(signers)

      await vault.rename('Renamed fixture')
      expectAllSharesLoaded(vault)
    },
    TEST_TIMEOUT_MS
  )
})

describe('FastVault.addPostQuantumKeys on an encrypted vault', () => {
  beforeEach(() => {
    configureWasm(async () => ({}))
  })

  it(
    'keeps the new ML-DSA share only in the encrypted vault file and recovers it after lock',
    async () => {
      const { storage, vault } = await importEncrypted(FAST_SIGNERS, false)
      const fastVault = vault as FastVault
      const serverManager = (fastVault as unknown as { context: { serverManager: object } }).context.serverManager
      Object.assign(serverManager, {
        addPostQuantumKeysToFastVault: vi.fn().mockResolvedValue({ publicKey: 'mldsa-pub', keyshare: MLDSA_SHARE }),
      })

      await fastVault.addPostQuantumKeys({
        email: 'user@example.com',
        password: PASSWORD,
      })

      expectNoSecrets(await storedRecord(storage))
      expectAllSharesLoaded(vault)

      vault.lock()
      expectNoSharesLoaded(vault)
      await vault.unlock(PASSWORD)
      expectAllSharesLoaded(vault)
    },
    TEST_TIMEOUT_MS
  )

  it(
    'saves a complete vault file and keeps the vault locked when lock() runs during the ceremony',
    async () => {
      const { storage, vault } = await importEncrypted(FAST_SIGNERS, false)
      const fastVault = vault as FastVault
      const { ceremony, started, finish } = stubPostQuantumCeremony(fastVault)

      const upgrading = fastVault.addPostQuantumKeys({ email: 'user@example.com', password: PASSWORD })
      await started
      vault.lock()
      finish()
      await upgrading

      const ceremonyVault = (ceremony.mock.calls[0] as unknown as [{ vault: CoreVault }])[0].vault
      expect(ceremonyVault.keyShares).toEqual({ ecdsa: ECDSA_SHARE, eddsa: EDDSA_SHARE })
      const record = await storedRecord(storage)
      expectNoSecrets(record)
      expect(record.publicKeyMldsa).toBe('mldsa-pub')
      expectFileHoldsAllShares(record.vultFileContent)
      expectNoSharesLoaded(vault)
      expect(vault.isUnlocked()).toBe(false)

      await vault.unlock(PASSWORD)
      expectAllSharesLoaded(vault)
    },
    TEST_TIMEOUT_MS
  )

  it(
    'rejects a ceremony result the vault file cannot hold, leaving the stored record unchanged',
    async () => {
      const { storage, vault } = await importEncrypted(FAST_SIGNERS, false)
      const before = await storedRecord(storage)
      const serverManager = (vault as unknown as { context: { serverManager: object } }).context.serverManager
      Object.assign(serverManager, {
        addPostQuantumKeysToFastVault: vi.fn().mockResolvedValue({ publicKey: 'mldsa-pub', keyshare: '' }),
      })

      await expect(
        (vault as FastVault).addPostQuantumKeys({ email: 'user@example.com', password: PASSWORD })
      ).rejects.toThrow('failed verification')
      expect(await storedRecord(storage)).toEqual(before)
      expect(keyMaterial(vault).keyShareMldsa).toBeUndefined()
    },
    TEST_TIMEOUT_MS
  )

  it(
    'upgrades a historical record without losing its plaintext-only chain share',
    async () => {
      const { storage } = await writeHistoricalRecord(FAST_SIGNERS, false)
      const vault = (await loadVault(storage)) as FastVault
      const { started, finish } = stubPostQuantumCeremony(vault)

      const upgrading = vault.addPostQuantumKeys({ email: 'user@example.com', password: PASSWORD })
      await started
      finish()
      await upgrading

      const upgraded = await storedRecord(storage)
      expectNoSecrets(upgraded)
      expectFileHoldsAllShares(upgraded.vultFileContent)
      expectAllSharesLoaded(vault)
    },
    TEST_TIMEOUT_MS
  )
})

describe('historical pending record', () => {
  beforeEach(() => {
    configureWasm(async () => ({}))
  })

  const writePendingRecord = async () => {
    const { storage, record } = await writeHistoricalRecord(FAST_SIGNERS)
    await storage.set(`pending:${ECDSA_PUB}`, record)
    await storage.remove(`vault:${ECDSA_PUB}`)
    const sdk = newSdk(storage)
    await sdk.initialize()
    const serverManager = (sdk as unknown as { context: { serverManager: object } }).context.serverManager
    return { storage, record, sdk, serverManager }
  }

  it(
    'stays untouched when verification fails',
    async () => {
      const { storage, record, sdk, serverManager } = await writePendingRecord()
      Object.assign(serverManager, { verifyVault: async () => false })

      await expect(sdk.verifyVault(ECDSA_PUB, '000000')).rejects.toThrow('Verification failed')
      expect(await storage.get(`pending:${ECDSA_PUB}`)).toEqual(record)
    },
    TEST_TIMEOUT_MS
  )

  it(
    'is promoted with its plaintext shares kept until the first authenticated unlock seals them',
    async () => {
      const { storage, sdk, serverManager } = await writePendingRecord()
      Object.assign(serverManager, { verifyVault: async () => true })

      const vault = await sdk.verifyVault(ECDSA_PUB, '000000')
      expect((await storedRecord(storage)).chainKeyShares).toEqual({ [Chain.Ethereum]: CHAIN_SHARE })

      await vault.unlock(PASSWORD)
      const sealed = await storedRecord(storage)
      expectNoSecrets(sealed)
      expectFileHoldsAllShares(sealed.vultFileContent)
    },
    TEST_TIMEOUT_MS
  )
})

describe('unencrypted vault', () => {
  beforeEach(() => {
    configureWasm(async () => ({}))
  })

  it(
    'keeps its shares in the stored record and in memory, and ignores lock',
    async () => {
      const storage = new MemoryStorage()
      const sdk = newSdk(storage)
      await sdk.initialize()
      const vault = await sdk.importVault(await createVaultBackup(buildCoreVault(SECURE_SIGNERS)))

      const record = await storedRecord(storage)
      expect(record.isEncrypted).toBe(false)
      expect(record.keyShareMldsa).toBe(MLDSA_SHARE)
      expect(record.chainKeyShares).toEqual({ [Chain.Ethereum]: CHAIN_SHARE })

      vault.lock()
      await vault.rename('Renamed fixture')
      expectAllSharesLoaded(vault)
    },
    TEST_TIMEOUT_MS
  )
})
