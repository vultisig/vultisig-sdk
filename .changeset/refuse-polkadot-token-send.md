---
'@vultisig/core-mpc': patch
'@vultisig/sdk': patch
---

Polkadot USDT and USDC sends are refused until token transfers are implemented. The Polkadot signer always built a native `Balances` transfer, so a token payload signed the token's base-unit amount as DOT (1,000 USDT became 0.1 DOT). `buildSendKeysignPayload` now throws `BuildKeysignPayloadError` with the new type `polkadot-token-send-unsupported` before any network call, which also refuses fee quotes through `getSendFeeEstimate`, and `getPolkadotSigningInputs` refuses a token payload built elsewhere. Native DOT sends sign exactly as before. Token balances, prices and `preparePolkadotAssetSend` are unchanged.
