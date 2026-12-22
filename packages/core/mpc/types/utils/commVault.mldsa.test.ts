import { create } from '@bufbuild/protobuf'
import { describe, expect, it } from 'vitest'

import { Vault } from '../../vault/Vault'
import { LibType } from '../vultisig/keygen/v1/lib_type_message_pb'
import { Vault as CommVault, Vault_KeyShareSchema, VaultSchema } from '../vultisig/vault/v1/vault_pb'
import { fromCommVault, toCommVault } from './commVault'

const mldsa65PublicKey = 'ab'.repeat(1952)
const mldsa44PublicKey = 'cd'.repeat(1312)

const baseVault: Vault = {
  name: 'PQ vault',
  publicKeys: { ecdsa: 'ecdsa-pub', eddsa: 'eddsa-pub' },
  signers: ['device-1', 'Server-1'],
  hexChainCode: 'chain-code',
  keyShares: { ecdsa: 'ecdsa-share', eddsa: 'eddsa-share' },
  localPartyId: 'device-1',
  libType: 'DKLS',
  isBackedUp: true,
  order: 0,
}

type CommVaultMldsaInput = {
  publicKeyMldsa44?: string
  publicKeyMldsa65?: string
  mldsaKeyShares?: { publicKey: string; keyshare: string }[]
}

const commVaultWith = ({
  publicKeyMldsa44 = '',
  publicKeyMldsa65 = '',
  mldsaKeyShares = [],
}: CommVaultMldsaInput): CommVault =>
  create(VaultSchema, {
    name: baseVault.name,
    publicKeyEcdsa: baseVault.publicKeys.ecdsa,
    publicKeyEddsa: baseVault.publicKeys.eddsa,
    signers: baseVault.signers,
    hexChainCode: baseVault.hexChainCode,
    localPartyId: baseVault.localPartyId,
    libType: LibType.DKLS,
    publicKeyMldsa44,
    publicKeyMldsa65,
    keyShares: [
      create(Vault_KeyShareSchema, { publicKey: baseVault.publicKeys.ecdsa, keyshare: 'ecdsa-share' }),
      create(Vault_KeyShareSchema, { publicKey: baseVault.publicKeys.eddsa, keyshare: 'eddsa-share' }),
      ...mldsaKeyShares.map(keyShare => create(Vault_KeyShareSchema, keyShare)),
    ],
  })

const keyShareFor = (vault: CommVault, publicKey: string) =>
  vault.keyShares.find(keyShare => keyShare.publicKey === publicKey)?.keyshare

describe('toCommVault ML-DSA fields', () => {
  it('writes an ML-DSA-65 key to public_key_mldsa65', () => {
    const comm = toCommVault({ ...baseVault, publicKeyMldsa: mldsa65PublicKey, keyShareMldsa: 'mldsa65-share' })

    expect(comm.publicKeyMldsa65).toBe(mldsa65PublicKey)
    expect(comm.publicKeyMldsa44).toBe('')
    expect(keyShareFor(comm, mldsa65PublicKey)).toBe('mldsa65-share')
  })

  it('writes a vault that only has a legacy ML-DSA-44 key to public_key_mldsa44', () => {
    const comm = toCommVault({ ...baseVault, publicKeyMldsa: mldsa44PublicKey, keyShareMldsa: 'mldsa44-share' })

    expect(comm.publicKeyMldsa65).toBe('')
    expect(comm.publicKeyMldsa44).toBe(mldsa44PublicKey)
    expect(keyShareFor(comm, mldsa44PublicKey)).toBe('mldsa44-share')
  })

  it('keeps the legacy ML-DSA-44 key next to an ML-DSA-65 key', () => {
    const comm = toCommVault({
      ...baseVault,
      publicKeyMldsa: mldsa65PublicKey,
      keyShareMldsa: 'mldsa65-share',
      legacyMldsa44: { publicKey: mldsa44PublicKey, keyShare: 'mldsa44-share' },
    })

    expect(comm.publicKeyMldsa65).toBe(mldsa65PublicKey)
    expect(comm.publicKeyMldsa44).toBe(mldsa44PublicKey)
    expect(keyShareFor(comm, mldsa65PublicKey)).toBe('mldsa65-share')
    expect(keyShareFor(comm, mldsa44PublicKey)).toBe('mldsa44-share')
  })

  it('writes no post-quantum fields for a vault without an ML-DSA key', () => {
    const comm = toCommVault(baseVault)

    expect(comm.publicKeyMldsa65).toBe('')
    expect(comm.publicKeyMldsa44).toBe('')
    expect(comm.keyShares).toHaveLength(2)
  })
})

describe('fromCommVault ML-DSA fields', () => {
  it('reads an ML-DSA-65 key from public_key_mldsa65', () => {
    const vault = fromCommVault(
      commVaultWith({
        publicKeyMldsa65: mldsa65PublicKey,
        mldsaKeyShares: [{ publicKey: mldsa65PublicKey, keyshare: 'mldsa65-share' }],
      })
    )

    expect(vault.publicKeyMldsa).toBe(mldsa65PublicKey)
    expect(vault.keyShareMldsa).toBe('mldsa65-share')
    expect(vault.legacyMldsa44).toBeUndefined()
  })

  it('reads an iOS or Android backup that kept the legacy key after an upgrade', () => {
    const vault = fromCommVault(
      commVaultWith({
        publicKeyMldsa44: mldsa44PublicKey,
        publicKeyMldsa65: mldsa65PublicKey,
        mldsaKeyShares: [
          { publicKey: mldsa44PublicKey, keyshare: 'mldsa44-share' },
          { publicKey: mldsa65PublicKey, keyshare: 'mldsa65-share' },
        ],
      })
    )

    expect(vault.publicKeyMldsa).toBe(mldsa65PublicKey)
    expect(vault.keyShareMldsa).toBe('mldsa65-share')
    expect(vault.legacyMldsa44).toEqual({ publicKey: mldsa44PublicKey, keyShare: 'mldsa44-share' })
  })

  it('reads a legacy backup whose only key is in public_key_mldsa44', () => {
    const vault = fromCommVault(
      commVaultWith({
        publicKeyMldsa44: mldsa44PublicKey,
        mldsaKeyShares: [{ publicKey: mldsa44PublicKey, keyshare: 'mldsa44-share' }],
      })
    )

    expect(vault.publicKeyMldsa).toBe(mldsa44PublicKey)
    expect(vault.keyShareMldsa).toBe('mldsa44-share')
    expect(vault.legacyMldsa44).toBeUndefined()
  })

  it('reads an ML-DSA-65 key that an older writer put in public_key_mldsa44 and moves it on export', () => {
    const vault = fromCommVault(
      commVaultWith({
        publicKeyMldsa44: mldsa65PublicKey,
        mldsaKeyShares: [{ publicKey: mldsa65PublicKey, keyshare: 'mldsa65-share' }],
      })
    )

    expect(vault.publicKeyMldsa).toBe(mldsa65PublicKey)

    const reexported = toCommVault(vault)
    expect(reexported.publicKeyMldsa65).toBe(mldsa65PublicKey)
    expect(reexported.publicKeyMldsa44).toBe('')
  })

  it('rejects a public_key_mldsa65 that is not 1952 bytes', () => {
    expect(() =>
      fromCommVault(
        commVaultWith({
          publicKeyMldsa65: mldsa44PublicKey,
          mldsaKeyShares: [{ publicKey: mldsa44PublicKey, keyshare: 'mldsa44-share' }],
        })
      )
    ).toThrow(/1952-byte ML-DSA-65 public key/)
  })

  it('rejects a public_key_mldsa65 without its keyshare', () => {
    expect(() => fromCommVault(commVaultWith({ publicKeyMldsa65: mldsa65PublicKey }))).toThrow(
      /keyshare for ML-DSA-65 public key/
    )
  })

  it('drops a legacy key whose keyshare is missing instead of failing the import', () => {
    const vault = fromCommVault(
      commVaultWith({
        publicKeyMldsa44: mldsa44PublicKey,
        publicKeyMldsa65: mldsa65PublicKey,
        mldsaKeyShares: [{ publicKey: mldsa65PublicKey, keyshare: 'mldsa65-share' }],
      })
    )

    expect(vault.publicKeyMldsa).toBe(mldsa65PublicKey)
    expect(vault.legacyMldsa44).toBeUndefined()
  })

  it('round-trips an upgraded vault without losing either key', () => {
    const upgraded: Vault = {
      ...baseVault,
      publicKeyMldsa: mldsa65PublicKey,
      keyShareMldsa: 'mldsa65-share',
      legacyMldsa44: { publicKey: mldsa44PublicKey, keyShare: 'mldsa44-share' },
    }

    const restored = fromCommVault(toCommVault(upgraded))

    expect(restored.publicKeyMldsa).toBe(mldsa65PublicKey)
    expect(restored.keyShareMldsa).toBe('mldsa65-share')
    expect(restored.legacyMldsa44).toEqual(upgraded.legacyMldsa44)
  })
})
