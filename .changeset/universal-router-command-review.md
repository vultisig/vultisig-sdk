---
'@vultisig/core-chain': minor
'@vultisig/sdk': patch
---

Expose command-level Universal Router review data for approval screens. Payment amounts distinguish literal values from router-balance, resolved, and open-delta sentinels, and commands whose opcode depends on the target router version require a verified command mask. Permit2 batch recipient and amount sentinels require verified batch mapping semantics, including on routers that share the same command mask. V4 reviews expose every settle, take, and portion in transaction order, including amounts, recipients, and payers. A resolved leg is not published as the trade size, including a resolved wrap used as an exact-out input cap, and a V4 plan the review cannot fully attribute stays unrecognized.
