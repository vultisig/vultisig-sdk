---
'@vultisig/core-chain': patch
'@vultisig/sdk': patch
---

A Jupiter swap quote no longer counts the fee account's rent in its network fee when that account already exists. The quote used to add 2,039,280 lamports (~0.002 SOL) whenever a platform fee was charged, but the prepended create instruction is idempotent and pays rent only the first time a fee account is made for a given fee owner and output mint. `getJupiterSwapQuote` now reads the account while the `/swap` request is in flight and adds the rent only when the account is missing; if that read fails or gets no answer within 20 seconds, the rent stays in, so the estimate errs high. The transaction itself is unchanged.

The max amount for a native-SOL Jupiter swap (`getSwapQuote().maxSwapable`, `swap({ amount: 'max' })`) now also holds back one token account's rent on top of `networkFee`. The transaction funds a temporary wSOL account from the user and refunds it only at the end. Without that headroom, a max swap failed on-chain once the fee account's rent left the quote. The reserve is not shown as a fee.
