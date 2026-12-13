/** FIPS 204 ML-DSA parameter sets. */
export type MldsaLevel = 44 | 65 | 87

/**
 * Parameter set for new post-quantum keys. Keysign does not use it: a
 * keyshare only signs at the level it was generated with, so vaults created
 * before ML-DSA-65 keep signing at ML-DSA-44.
 */
export const mldsaKeygenLevel: MldsaLevel = 65

const mldsaLevelByPublicKeySize: Partial<Record<number, MldsaLevel>> = {
  1312: 44,
  1952: 65,
  2592: 87,
}

/**
 * Returns the parameter set of a raw ML-DSA public key from its FIPS 204
 * encoded size, or undefined for any other size.
 */
export const getMldsaLevelForPublicKey = (publicKey: Uint8Array): MldsaLevel | undefined =>
  mldsaLevelByPublicKeySize[publicKey.length]

/**
 * Returns the parameter set of a hex-encoded raw ML-DSA public key, or
 * undefined when its length does not match a known key size.
 */
export const getMldsaLevelForPublicKeyHex = (publicKeyHex: string): MldsaLevel | undefined =>
  mldsaLevelByPublicKeySize[publicKeyHex.length / 2]
