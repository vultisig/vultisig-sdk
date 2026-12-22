import { assertMldsa65PublicKeyHex } from '@vultisig/core-mpc/mldsa/mldsaLevel'
import { shouldBePresent } from '@vultisig/lib-utils/assert/shouldBePresent'

/**
 * Returns the vault's ML-DSA-65 public key for a QBTC transaction. Throws when
 * the vault has no post-quantum key or holds only an ML-DSA-44 key: QBTC
 * accepts ML-DSA-65 account keys alone, so a transaction built from any other
 * key would be rejected by the chain.
 */
export const requireQbtcPublicKey = (publicKeyMldsa: string | undefined, purpose: string): string =>
  assertMldsa65PublicKeyHex(
    shouldBePresent(publicKeyMldsa, `Vault MLDSA public key required for ${purpose}`),
    `Vault MLDSA public key for ${purpose}`
  )
