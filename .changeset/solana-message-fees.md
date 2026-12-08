---
'@vultisig/core-chain': patch
'@vultisig/sdk': patch
---

Include declared Ed25519, Secp256k1, and Secp256r1 verification signatures in Solana message base fees. Use the runtime's small default compute allocation for Ed25519/Secp256k1 instructions and BPF loaders while preserving the current mainnet Vote allocation and explicit compute budgets.
