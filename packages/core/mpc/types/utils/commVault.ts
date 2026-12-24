import { create } from '@bufbuild/protobuf'
import { Timestamp, TimestampSchema } from '@bufbuild/protobuf/wkt'
import { Chain } from '@vultisig/core-chain/Chain'
import { getChainKind } from '@vultisig/core-chain/ChainKind'
import {
  signatureAlgorithms,
  SignatureAlgorithm,
  signingAlgorithms,
} from '@vultisig/core-chain/signing/SignatureAlgorithm'
import { assertMldsa65PublicKeyHex, isMldsa65PublicKeyHex } from '@vultisig/core-mpc/mldsa/mldsaLevel'
import { isKeyImportVault, LegacyMldsaKey, Vault } from '@vultisig/core-mpc/vault/Vault'
import { shouldBePresent } from '@vultisig/lib-utils/assert/shouldBePresent'
import { pick } from '@vultisig/lib-utils/record/pick'
import { recordFromKeys } from '@vultisig/lib-utils/record/recordFromKeys'
import { toEntries } from '@vultisig/lib-utils/record/toEntries'
import { convertDuration } from '@vultisig/lib-utils/time/convertDuration'

import { hasServer } from '../../devices/localPartyId'
import {
  Vault as CommVault,
  Vault_ChainPublicKeySchema,
  Vault_KeyShareSchema,
  VaultSchema,
} from '../vultisig/vault/v1/vault_pb'
import { fromLibType, toLibType } from './libType'

const chainValues = new Set<string>(Object.values(Chain))
const isChain = (value: unknown): value is Chain => typeof value === 'string' && chainValues.has(value)

const isoStringToProtoTimestamp = (timestamp: number): Timestamp => {
  const seconds = Math.floor(convertDuration(timestamp, 'ms', 's'))
  const nanos = convertDuration(timestamp - convertDuration(seconds, 's', 'ms'), 'ms', 'ns')
  return create(TimestampSchema, { seconds: BigInt(seconds), nanos })
}

type MldsaBackupFields = {
  publicKeyMldsa65: string
  publicKeyMldsa44: string
  keyShares: { publicKey: string; keyshare: string }[]
}

/**
 * Backup fields for the vault's post-quantum keys. An ML-DSA-65 key goes in
 * `public_key_mldsa65`, and a legacy ML-DSA-44 key, whether it is the vault's
 * only key or one kept after an upgrade, goes in `public_key_mldsa44`.
 */
const toMldsaBackupFields = ({ publicKeyMldsa, keyShareMldsa, legacyMldsa44 }: Vault): MldsaBackupFields => {
  if (!publicKeyMldsa || !keyShareMldsa) {
    return { publicKeyMldsa65: '', publicKeyMldsa44: '', keyShares: [] }
  }

  if (!isMldsa65PublicKeyHex(publicKeyMldsa)) {
    return {
      publicKeyMldsa65: '',
      publicKeyMldsa44: publicKeyMldsa,
      keyShares: [{ publicKey: publicKeyMldsa, keyshare: keyShareMldsa }],
    }
  }

  return {
    publicKeyMldsa65: publicKeyMldsa,
    publicKeyMldsa44: legacyMldsa44?.publicKey ?? '',
    keyShares: [
      { publicKey: publicKeyMldsa, keyshare: keyShareMldsa },
      ...(legacyMldsa44 ? [{ publicKey: legacyMldsa44.publicKey, keyshare: legacyMldsa44.keyShare }] : []),
    ],
  }
}

type VaultMldsaKeys = Pick<Vault, 'publicKeyMldsa' | 'keyShareMldsa' | 'legacyMldsa44'>

/**
 * Reads the vault's post-quantum keys from a backup. `public_key_mldsa65` is
 * read first and must hold a 1952-byte key. Without it, `public_key_mldsa44`
 * is the vault's key: an ML-DSA-44 key from an older backup, or an ML-DSA-65
 * key written by a client that predates the new field. A legacy key next to an
 * ML-DSA-65 key is kept only if its keyshare is in the backup.
 */
const fromMldsaBackupFields = (vault: CommVault): VaultMldsaKeys => {
  const findKeyShare = (publicKey: string) => vault.keyShares.find(ks => ks.publicKey === publicKey)?.keyshare

  if (vault.publicKeyMldsa65) {
    const publicKeyMldsa = assertMldsa65PublicKeyHex(vault.publicKeyMldsa65, 'Vault backup public_key_mldsa65')
    const keyShareMldsa = shouldBePresent(
      findKeyShare(publicKeyMldsa),
      `keyshare for ML-DSA-65 public key ${publicKeyMldsa}`
    )
    const legacyPublicKey = vault.publicKeyMldsa44
    const legacyKeyShare =
      legacyPublicKey && legacyPublicKey !== publicKeyMldsa ? findKeyShare(legacyPublicKey) : undefined
    const legacyMldsa44: LegacyMldsaKey | undefined =
      legacyPublicKey && legacyKeyShare ? { publicKey: legacyPublicKey, keyShare: legacyKeyShare } : undefined

    return { publicKeyMldsa, keyShareMldsa, legacyMldsa44 }
  }

  if (vault.publicKeyMldsa44) {
    return {
      publicKeyMldsa: vault.publicKeyMldsa44,
      keyShareMldsa: shouldBePresent(
        findKeyShare(vault.publicKeyMldsa44),
        `keyshare for MLDSA public key ${vault.publicKeyMldsa44}`
      ),
    }
  }

  return {}
}

/** Converts a vault into the protobuf message stored in `.vult` backups. */
export const toCommVault = (vault: Vault): CommVault => {
  const mldsa = toMldsaBackupFields(vault)

  return create(VaultSchema, {
    ...pick(vault, ['name', 'signers', 'hexChainCode', 'localPartyId', 'resharePrefix']),
    createdAt: vault.createdAt ? isoStringToProtoTimestamp(vault.createdAt) : undefined,
    keyShares: [
      ...toEntries(vault.keyShares).map(({ key, value }) =>
        create(Vault_KeyShareSchema, {
          publicKey: vault.publicKeys[key as (typeof signingAlgorithms)[number]],
          keyshare: value,
        })
      ),
      ...toEntries(vault.chainKeyShares ?? {}).map(({ key, value }) =>
        create(Vault_KeyShareSchema, {
          publicKey: shouldBePresent(vault.chainPublicKeys?.[key as Chain]),
          keyshare: value,
        })
      ),
      ...mldsa.keyShares.map(keyShare => create(Vault_KeyShareSchema, keyShare)),
    ],
    publicKeyEcdsa: vault.publicKeys.ecdsa,
    publicKeyEddsa: vault.publicKeys.eddsa,
    publicKeyMldsa44: mldsa.publicKeyMldsa44,
    publicKeyMldsa65: mldsa.publicKeyMldsa65,
    libType: toLibType(isKeyImportVault(vault) ? 'KeyImport' : vault.libType),
    chainPublicKeys: toEntries(vault.chainPublicKeys ?? {}).map(({ key, value }) =>
      create(Vault_ChainPublicKeySchema, {
        publicKey: value,
        chain: key,
        isEddsa: signatureAlgorithms[getChainKind(key as Chain)] === 'eddsa',
      })
    ),
  })
}

/** Converts a `.vult` backup's protobuf message into a vault. */
export const fromCommVault = (vault: CommVault): Vault => {
  const allChainPublicKeys: Partial<Record<Chain, string>> = {}
  const chainKeyShares: Partial<Record<Chain, string>> = {}
  const chainsByPublicKey = new Map<string, Chain[]>()
  const publicKeys = {
    ecdsa: vault.publicKeyEcdsa,
    eddsa: vault.publicKeyEddsa,
  }

  vault.chainPublicKeys.forEach(cp => {
    if (!isChain(cp.chain)) return
    const chain = cp.chain

    // If this chain was previously mapped to a different public key, remove
    // the stale association so both maps stay in sync.
    const previousPublicKey = allChainPublicKeys[chain]
    if (previousPublicKey !== undefined && previousPublicKey !== cp.publicKey) {
      const previousChains = chainsByPublicKey.get(previousPublicKey)
      if (previousChains) {
        const updated = previousChains.filter(c => c !== chain)
        if (updated.length > 0) {
          chainsByPublicKey.set(previousPublicKey, updated)
        } else {
          chainsByPublicKey.delete(previousPublicKey)
        }
      }
    }

    allChainPublicKeys[chain] = cp.publicKey
    const existing = chainsByPublicKey.get(cp.publicKey) ?? []
    if (!existing.includes(chain)) {
      existing.push(chain)
    }
    chainsByPublicKey.set(cp.publicKey, existing)
  })

  const keyShares = recordFromKeys(
    signingAlgorithms,
    algorithm =>
      shouldBePresent(vault.keyShares.find(keyShare => keyShare.publicKey === publicKeys[algorithm])).keyshare
  )

  const { publicKeyMldsa, keyShareMldsa, legacyMldsa44 } = fromMldsaBackupFields(vault)

  // Chains that derive the same key (all EVM chains, the Cosmos-SDK chains, ...) each run
  // their own key-import ceremony, so a backup can hold several distinct keyshares under one
  // public key. They are stored root keyshares first, then in `chainPublicKeys` order, so the
  // n-th chain using a public key owns the n-th keyshare stored under it. Collapsing them onto
  // a single keyshare makes every other chain of the group sign with a share the other party
  // did not pair with ("Invalid final_session_id").
  const rootPublicKeys = new Set([vault.publicKeyEcdsa, vault.publicKeyEddsa, vault.publicKeyMldsa44])
  const seenByPublicKey = new Map<string, number>()
  const lastKeyShareByPublicKey = new Map<string, string>()
  vault.keyShares.forEach(keyShare => {
    const chains = chainsByPublicKey.get(keyShare.publicKey)
    if (!chains) return
    const seen = seenByPublicKey.get(keyShare.publicKey) ?? 0
    seenByPublicKey.set(keyShare.publicKey, seen + 1)
    lastKeyShareByPublicKey.set(keyShare.publicKey, keyShare.keyshare)
    const index = rootPublicKeys.has(keyShare.publicKey) ? seen - 1 : seen
    if (index >= 0 && index < chains.length) {
      chainKeyShares[chains[index]] = keyShare.keyshare
    }
  })
  // Backups that store one keyshare per key: every chain on that key uses it.
  chainsByPublicKey.forEach((chains, publicKey) => {
    const keyshare = lastKeyShareByPublicKey.get(publicKey)
    if (keyshare === undefined) return
    chains.forEach(chain => {
      if (!(chain in chainKeyShares)) chainKeyShares[chain] = keyshare
    })
  })

  const chainPublicKeysWithKeyShare = toEntries(allChainPublicKeys)
  const missingPublicKeys = Array.from(
    new Set(chainPublicKeysWithKeyShare.filter(({ key }) => !(key in chainKeyShares)).map(({ value }) => value))
  )
  if (missingPublicKeys.length > 0) {
    throw new Error(`Backup is missing keyshares for public keys: ${missingPublicKeys.join(', ')}`)
  }
  const chainPublicKeys = chainPublicKeysWithKeyShare.reduce<Partial<Record<Chain, string>>>((acc, { key, value }) => {
    acc[key] = value
    return acc
  }, {})

  return {
    ...pick(vault, ['name', 'signers', 'hexChainCode', 'localPartyId', 'resharePrefix', 'libType']),
    createdAt: vault.createdAt ? convertDuration(Number(vault.createdAt.seconds), 's', 'ms') : undefined,
    publicKeys,
    keyShares,
    publicKeyMldsa,
    keyShareMldsa,
    ...(legacyMldsa44 ? { legacyMldsa44 } : {}),
    chainKeyShares: Object.keys(chainKeyShares).length > 0 ? chainKeyShares : undefined,
    chainPublicKeys: Object.keys(chainPublicKeys).length > 0 ? chainPublicKeys : undefined,
    libType: fromLibType(vault.libType),
    isBackedUp: false,
    order: 0,
    lastPasswordVerificationTime: hasServer(vault.signers) ? Date.now() : undefined,
  }
}
