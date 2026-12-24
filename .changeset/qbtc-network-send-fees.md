---
'@vultisig/core-chain': patch
'@vultisig/core-mpc': patch
'@vultisig/sdk': patch
---

Price native QBTC sends using the node's minimum gas price and the signed gas limit, raising a fee below the chain default and falling back to the previous fee when the network price is unavailable.
