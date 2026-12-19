---
'@vultisig/core-chain': minor
'@vultisig/core-mpc': minor
'@vultisig/sdk': patch
---

Sui sends now spend SIP-58 address balances. A wallet funded through `send_funds` holds SUI or tokens in its address balance, not as `Coin` objects, so its balance showed up but every send failed coin-object preflight. When owned coins cannot cover the amount and gas but owned coins plus address balances can, `buildSendKeysignPayload` builds the transfer as a programmable transaction: it withdraws the shortfall with `0x2::coin::redeem_funds`, pays gas from a SUI coin or the SUI address balance (with a `ValidDuring` expiration when there is no gas coin), prices it by simulation, and carries it in `signData.signSui` for verbatim signing. `toAddress`, `toAmount` and the fee still describe the transfer. Sends that owned coins cover keep the WalletCore `Pay` / `PaySui` path unchanged. New exports: `buildSuiAddressBalanceTransfer` (`@vultisig/core-chain/chains/sui/addressBalanceTransfer`), plus `planSuiAddressBalanceSend` and `getSuiAddressBalanceSendSignData` (`@vultisig/core-mpc/keysign/send/suiAddressBalance`). `getSuiPrebuiltGasData` now reads gas from transactions whose expiration the installed `@mysten/sui` cannot decode (`Validity`), instead of returning no fee. On React Native, the Sui client's `core` namespace is now reachable.
