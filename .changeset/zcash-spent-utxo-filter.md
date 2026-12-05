---
'@vultisig/core-chain': patch
'@vultisig/sdk': patch
---

fix(core-chain): drop Zcash UTXOs the node reports spent (Blockchair's address index lists spent outputs), so balances and keysign inputs only use coins `gettxout` confirms unspent
