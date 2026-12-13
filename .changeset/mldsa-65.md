---
"@vultisig/core-mpc": major
"@vultisig/core-chain": major
"@vultisig/sdk": major
"@vultisig/cli": major
---

Generate new post-quantum keys with ML-DSA-65. Keysign uses the level of the vault's own key share, taken from its public key size, so vaults that already hold ML-DSA-44 keys keep signing at ML-DSA-44. The serialized vault field keeps its legacy name for wire compatibility.

Align QBTC public-key encoding and address derivation with ML-DSA-65, and use sign mode 1000 for SHA256(SignDoc) verification. QBTC accepts only ML-DSA-65 account keys, so a vault with ML-DSA-44 keys cannot transact on QBTC.
