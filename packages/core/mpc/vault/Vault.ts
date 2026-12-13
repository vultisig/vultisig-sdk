import { Chain } from '@vultisig/core-chain/Chain'
import { PublicKeys } from '@vultisig/core-chain/publicKey/PublicKeys'
import { signingAlgorithms } from '@vultisig/core-chain/signing/SignatureAlgorithm'
import { MpcLib } from '@vultisig/core-mpc/mpcLib'

export type VaultKeyShares = Record<(typeof signingAlgorithms)[number], string>

export type VaultAllKeyShares = {
  keyShares: VaultKeyShares
  chainKeyShares?: Partial<Record<Chain, string>>
  keyShareMldsa?: string
}

/** A post-quantum public key and the local party's keyshare for it. */
export type LegacyMldsaKey = {
  publicKey: string
  keyShare: string
}

/** A vault's identity, key material and local metadata. */
export type Vault = {
  name: string
  publicKeys: PublicKeys
  signers: string[]
  createdAt?: number
  hexChainCode: string
  keyShares: VaultKeyShares
  localPartyId: string
  // should only be present in legacy GG20 vaults
  resharePrefix?: string
  libType: MpcLib
  isBackedUp: boolean
  order: number
  folderId?: string
  lastPasswordVerificationTime?: number
  chainPublicKeys?: Partial<Record<Chain, string>>
  chainKeyShares?: Partial<Record<Chain, string>>
  publicKeyMldsa?: string
  keyShareMldsa?: string
  /**
   * The ML-DSA-44 key a vault held before it generated an ML-DSA-65 key.
   * Never used for signing; kept only so backups carry it in
   * `public_key_mldsa44`, as iOS and Android do.
   */
  legacyMldsa44?: LegacyMldsaKey
  /** Zcash Sapling key material (legacy / storage). */
  saplingExtras?: string
}

/** The vault's id: its ECDSA public key. */
export const getVaultId = (vault: Vault): string => vault.publicKeys.ecdsa

/** True for a vault imported from a seed phrase, which holds per-chain keys. */
export const isKeyImportVault = (vault: Vault): boolean =>
  vault.chainPublicKeys !== undefined && Object.keys(vault.chainPublicKeys).length > 0
