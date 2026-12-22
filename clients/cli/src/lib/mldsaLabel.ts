import { getMldsaLevelForPublicKeyHex } from '@vultisig/core-mpc/mldsa/mldsaLevel'

/**
 * Names the ML-DSA parameter set of a vault's post-quantum key, such as
 * "ML-DSA-65". Vaults keep ML-DSA-44 keys from before ML-DSA-65, so the level
 * comes from the key size; without a key of known size it is plain "ML-DSA".
 */
export const getMldsaLabel = (publicKeyMldsa: string | undefined): string => {
  const level = publicKeyMldsa === undefined ? undefined : getMldsaLevelForPublicKeyHex(publicKeyMldsa)
  return level === undefined ? 'ML-DSA' : `ML-DSA-${level}`
}
