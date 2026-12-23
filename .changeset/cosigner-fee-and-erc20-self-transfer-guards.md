---
'@vultisig/core-chain': patch
'@vultisig/core-mpc': patch
---

Enforce co-signer pre-sign safety bounds in the Solana, Ripple, and EVM signing-input resolvers (and clamp Solana's dynamic priority-fee estimate to the same 100,000,000 µlamports/CU ceiling): refuse Solana priority fee prices above 100,000,000 µlamports/CU or compute limits above 1,400,000 CU, refuse XRP fees above 2,000,000 drops on both native and dApp `signRipple` payloads, and refuse ERC-20 transfers addressed to the token's own contract.
