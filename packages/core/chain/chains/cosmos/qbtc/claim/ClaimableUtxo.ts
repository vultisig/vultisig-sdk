/** A Bitcoin UTXO that can potentially be claimed on the QBTC chain. */
export type ClaimableUtxo = {
  txid: string
  vout: number
  /** BTC amount in satoshis. */
  amount: number
}

/** A current Bitcoin output together with its QBTC claim availability. */
export type QbtcClaimUtxo = ClaimableUtxo & {
  bitcoinAmount: number
  blockHeight: number
  state:
    | 'claims-disabled'
    | 'snapshot-loading'
    | 'not-indexed'
    | 'not-entitled'
    | 'invalid-address'
    | 'waiting'
    | 'claimable'
  blocksRemaining?: number
  etaSeconds?: number
  claimableAtProcessedHeight?: string
}

export type QbtcClaimSnapshot = {
  utxos: QbtcClaimUtxo[]
  lastProcessedBlock: string
  bitcoinTip?: number
  claimsDisabled: boolean
  snapshotLoaded: boolean
}
