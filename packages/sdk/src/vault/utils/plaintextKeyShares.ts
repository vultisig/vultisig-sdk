import { fromBinary } from '@bufbuild/protobuf'
import { Chain } from '@vultisig/core-chain/Chain'
import { fromCommVault } from '@vultisig/core-mpc/types/utils/commVault'
import { VaultSchema } from '@vultisig/core-mpc/types/vultisig/vault/v1/vault_pb'
import { vaultContainerFromString } from '@vultisig/core-mpc/vault/utils/vaultContainerFromString'
import type { Vault as CoreVault } from '@vultisig/core-mpc/vault/Vault'
import { decryptVaultBackupWithPassword } from '@vultisig/lib-utils/encryption/vaultBackup/decryptVaultBackupWithPassword'
import { fromBase64 } from '@vultisig/lib-utils/fromBase64'
import { areEqualRecords } from '@vultisig/lib-utils/record/areEqualRecords'
import { omit } from '@vultisig/lib-utils/record/omit'

import type { VaultData } from '../../types'
import { createVaultBackup } from '../../utils/export'

const chains = new Set<string>(Object.values(Chain))
const isChain = (value: string): value is Chain => chains.has(value)

/** True when an encrypted vault record holds key shares outside its encrypted vault file. */
export const hasPlaintextKeyShares = (vaultData: VaultData): boolean =>
  vaultData.isEncrypted && (vaultData.keyShareMldsa !== undefined || vaultData.chainKeyShares !== undefined)

/** Drops the key shares an encrypted vault record must keep only inside its encrypted vault file. */
export const withoutPlaintextKeyShares = (vaultData: VaultData): VaultData =>
  hasPlaintextKeyShares(vaultData) ? omit(vaultData, 'keyShareMldsa', 'chainKeyShares') : vaultData

/** Decodes a `.vult` backup, decrypting it when the container is encrypted. */
export const decodeVaultBackup = (vultFileContent: string, password?: string): CoreVault => {
  const container = vaultContainerFromString(vultFileContent.trim())
  let vaultBase64 = container.vault
  if (container.isEncrypted) {
    if (!password) throw new Error('Password required to decrypt the vault file')
    vaultBase64 = Buffer.from(decryptVaultBackupWithPassword(password, fromBase64(container.vault))).toString('base64')
  }
  return fromCommVault(fromBinary(VaultSchema, fromBase64(vaultBase64)))
}

const sameKeyMaterial = (left: CoreVault, right: CoreVault): boolean =>
  areEqualRecords(left.keyShares, right.keyShares) &&
  left.keyShareMldsa === right.keyShareMldsa &&
  left.publicKeyMldsa === right.publicKeyMldsa &&
  areEqualRecords(left.chainKeyShares ?? {}, right.chainKeyShares ?? {}) &&
  areEqualRecords(left.chainPublicKeys ?? {}, right.chainPublicKeys ?? {})

/** True when the backup decodes to exactly the key material of `vault`. */
export const backupHoldsKeyMaterial = (vultFileContent: string, password: string | undefined, vault: CoreVault) => {
  try {
    return sameKeyMaterial(decodeVaultBackup(vultFileContent, password), vault)
  } catch {
    return false
  }
}

/**
 * Adds the key shares a vault record holds that its decoded vault file lacks, with their public keys.
 * Returns null when a record share disagrees with the vault file or has no public key, since then
 * neither copy can be dropped safely.
 */
export const withRecordKeyShares = (vault: CoreVault, vaultData: VaultData): CoreVault | null => {
  let merged = vault

  if (vaultData.keyShareMldsa !== undefined && vaultData.keyShareMldsa !== vault.keyShareMldsa) {
    const publicKeyMldsa = vault.publicKeyMldsa ?? vaultData.publicKeyMldsa
    if (vault.keyShareMldsa !== undefined || !publicKeyMldsa) return null
    merged = { ...merged, publicKeyMldsa, keyShareMldsa: vaultData.keyShareMldsa }
  }

  for (const [chain, share] of Object.entries(vaultData.chainKeyShares ?? {})) {
    if (share === undefined) continue
    if (!isChain(chain)) return null
    const existing = merged.chainKeyShares?.[chain]
    if (existing === share) continue
    if (existing !== undefined) return null
    const publicKey = merged.chainPublicKeys?.[chain] ?? vaultData.chainPublicKeys?.[chain]
    if (!publicKey) return null
    merged = {
      ...merged,
      chainPublicKeys: { ...merged.chainPublicKeys, [chain]: publicKey },
      chainKeyShares: { ...merged.chainKeyShares, [chain]: share },
    }
  }

  return merged
}

const sealIntoVaultFile = async (vaultData: VaultData, password: string): Promise<VaultData | null> => {
  const vault = decodeVaultBackup(vaultData.vultFileContent, password)
  const merged = withRecordKeyShares(vault, vaultData)
  if (!merged) return null
  if (merged === vault) return withoutPlaintextKeyShares(vaultData)

  const vultFileContent = await createVaultBackup(merged, password)
  if (!backupHoldsKeyMaterial(vultFileContent, password, merged)) return null

  return withoutPlaintextKeyShares({
    ...vaultData,
    vultFileContent,
    publicKeyMldsa: merged.publicKeyMldsa,
    chainPublicKeys: merged.chainPublicKeys,
  })
}

/**
 * Moves the plaintext key shares of an encrypted vault record into its vault file and drops them
 * from the record. Returns null, leaving the caller to keep the record as it is, when the password
 * does not open the vault file, a share conflicts with it, or the rewritten file does not decode
 * to every share.
 */
export const sealPlaintextKeyShares = async (vaultData: VaultData, password: string): Promise<VaultData | null> => {
  try {
    return await sealIntoVaultFile(vaultData, password)
  } catch {
    return null
  }
}
