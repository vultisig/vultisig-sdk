---
'@vultisig/core-chain': patch
'@vultisig/sdk': patch
---

fix(swap/swapkit): a bare `noRoutesFound` is reported as "amount too small" only when one quote provider lists both tokens in its `/tokens` catalogue, not merely both chains. A token pair no provider routes (for example NEAR → BSC.CAKE) now reports "no route" instead of asking for a larger amount that would never route.
