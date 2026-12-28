/** QBTC Cosmos REST API. Balances, account state, broadcast, status, governance and staking all read from here. */
export const qbtcRestUrl = 'https://rest.qbtc.net'

/** QBTC CometBFT RPC, including `/websocket`. The SDK itself uses {@link qbtcRestUrl}; this is for clients that need a Tendermint RPC endpoint. */
export const qbtcTendermintRpcUrl = 'https://rpc.qbtc.net'
