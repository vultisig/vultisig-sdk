---
'@vultisig/sdk': patch
---

Password-encrypted vaults no longer store their ML-DSA share (`keyShareMldsa`) or per-chain shares (`chainKeyShares`) in plain text in the stored vault record. New, imported and post-quantum-upgraded vaults keep these shares inside the encrypted vault file only, like the ECDSA/EdDSA shares. A record an older SDK wrote is left as it is on load; the first successful unlock moves any share missing from the encrypted vault file into it, verifies the rewritten file, and only then drops the plaintext copy. `lock()` now clears every key share from memory, and `addPostQuantumKeys()` builds the upgraded vault file from the decrypted vault file, so locking during the ceremony no longer saves a backup with missing shares.
