---
'@vultisig/core-chain': minor
'@vultisig/sdk': minor
---

QBTC now uses its own hosts: REST at `https://rest.qbtc.net` (`qbtcRestUrl`) and claim proofs at `https://proof-service.qbtc.net` (`defaultProofServiceUrl`, previously a host that no longer resolves). `qbtcTendermintRpcUrl` is no longer deprecated and points at the CometBFT RPC, `https://rpc.qbtc.net`; it used to be an alias of `qbtcRestUrl`, so use `qbtcRestUrl` for REST calls.
