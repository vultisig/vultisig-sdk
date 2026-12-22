---
"@vultisig/core-mpc": major
"@vultisig/core-chain": major
"@vultisig/sdk": major
"@vultisig/cli": major
---

Generate new post-quantum keys with ML-DSA-65. Keysign uses the level of the vault's own key share, taken from its public key size, so vaults that already hold ML-DSA-44 keys keep signing at ML-DSA-44.

Backups store an ML-DSA-65 key in the `public_key_mldsa65` field from commondata#121, as iOS and Android do. A 1952-byte key is required there on import. A key in `public_key_mldsa44` is still read: an ML-DSA-44 key from an older backup, or an ML-DSA-65 key an older writer put there, which the next export moves to the new field. A vault that upgraded keeps its old ML-DSA-44 key in `public_key_mldsa44` and on `Vault.legacyMldsa44`; it is never used for signing.

A Fast Vault that holds only an ML-DSA-44 key can now run `addPostQuantumKeys` to generate an ML-DSA-65 key. Only a vault that already has an ML-DSA-65 key is refused. The keygen result must be a 1952-byte key, and the vault's QBTC address and balance are derived again from the new key.

Align QBTC public-key encoding and address derivation with ML-DSA-65, and use sign mode 1000 for SHA256(SignDoc) verification. QBTC accepts only ML-DSA-65 account keys, so vaults without an ML-DSA-65 key cannot derive a QBTC address or transact on the chain. QBTC addresses are always derived from the current key, avoiding stale addresses cached by earlier SDK releases.

The vault-free helpers `prepareSendTxFromKeys` and `getMaxSendAmountFromKeys`, and the vault's QBTC fee estimate, now reject a QBTC request whose ML-DSA key is not a 1952-byte ML-DSA-65 key, instead of building a transaction the chain would refuse.
