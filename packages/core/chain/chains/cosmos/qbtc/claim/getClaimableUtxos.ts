import { Chain } from '@vultisig/core-chain/Chain'
import { qbtcRestUrl } from '@vultisig/core-chain/chains/cosmos/qbtc/tendermintRpcUrl'
import { getUtxoAddressInfo } from '@vultisig/core-chain/chains/utxo/client/getUtxoAddressInfo'
import { queryUrl } from '@vultisig/lib-utils/query/queryUrl'

import { ClaimableUtxo, QbtcClaimSnapshot, QbtcClaimUtxo } from './ClaimableUtxo'
import { detectBtcAddressType } from './detectBtcAddressType'
import { getClaimWithProofDisabled } from './getClaimWithProofDisabled'

type GetClaimableUtxosInput = {
  btcAddress: string
}

type QbtcUtxoResponse = {
  utxo?: {
    txid: string
    vout?: number
    entitled_amount?: string
    block_height?: string
    script_pub_key?: { address?: string }
  }
}

const bitcoinBlockSeconds = 600

/** Returns the chain's UTXO record, even when it has no entitlement left. */
const getOnChainUtxo = async ({ txid, vout }: Pick<ClaimableUtxo, 'txid' | 'vout'>) => {
  const response = await fetch(`${qbtcRestUrl}/qbtc/v1/utxo/${txid}/${vout}`)
  if (response.status === 404) return undefined

  if (response.status === 500) {
    // The QBTC REST gateway can wrap an unregistered UTXO in a key-not-found 500.
    const error: { code?: number; message?: string } | null = await response.json().catch(() => null)
    if (
      error?.code === 2 &&
      typeof error.message === 'string' &&
      error.message.includes(`UTXO not found: txid=${txid} vout=${vout}`)
    ) {
      return undefined
    }
  }

  if (!response.ok) {
    throw new Error(`Failed to verify UTXO ${txid}:${vout} on QBTC chain (${response.status} ${response.statusText})`)
  }

  const body: QbtcUtxoResponse = await response.json()
  if (!body.utxo || body.utxo.txid !== txid || (body.utxo.vout ?? 0) !== vout) {
    throw new Error(`Invalid QBTC UTXO response for ${txid}:${vout}`)
  }
  return body.utxo
}

const getLastProcessedBlock = async () => {
  const { height } = await queryUrl<{ height: string }>(`${qbtcRestUrl}/qbtc/v1/last_processed_block`)
  return BigInt(height)
}

const getMinConfirmations = async () => {
  const { param } = await queryUrl<{ param: { value: string } }>(
    `${qbtcRestUrl}/qbtc/v1/params/MinUtxoConfirmationBlocks`
  )
  return BigInt(param.value)
}

/** Read QBTC module state through the Cosmos ABCI REST endpoint. */
const getQbtcStoreValue = async (key: Buffer): Promise<Buffer | undefined> => {
  const params = new URLSearchParams({ path: '/store/qbtc/key', data: key.toString('base64') })
  const response = await queryUrl<{ code: number; value?: string | null }>(
    `${qbtcRestUrl}/cosmos/base/tendermint/v1beta1/abci_query?${params}`
  )
  if (response.code !== 0) throw new Error(`Failed to read QBTC snapshot state (${response.code})`)
  return response.value ? Buffer.from(response.value, 'base64') : undefined
}

/** Mirrors UtxoSnapshotLoaded: no hash for the next chunk means loading is complete. */
const getSnapshotLoaded = async () => {
  const loaded = await getQbtcStoreValue(Buffer.from('genesis_chunks_loaded'))
  const nextChunk = Buffer.alloc(8)
  nextChunk.writeBigUInt64BE(loaded ? loaded.readBigUInt64BE() : 0n)
  const hash = await getQbtcStoreValue(Buffer.concat([Buffer.from('genesis_chunk_hashes'), nextChunk]))
  return hash === undefined
}

const getWait = (height: bigint, lastProcessedBlock: bigint, minConfirmations: bigint) => {
  const claimableAt = height + (minConfirmations > 0n ? minConfirmations : 0n)
  if (claimableAt <= lastProcessedBlock) return undefined
  const blocksRemaining = Number(claimableAt - lastProcessedBlock)
  return {
    blocksRemaining,
    etaSeconds: blocksRemaining * bitcoinBlockSeconds,
    claimableAtProcessedHeight: claimableAt.toString(),
  }
}

/**
 * Bitcoin discovers current outpoints and estimates the wait for unindexed ones.
 * QBTC alone determines whether a registered output is ready to claim.
 */
export const getQbtcClaimUtxos = async ({ btcAddress }: GetClaimableUtxosInput): Promise<QbtcClaimSnapshot> => {
  const [response, lastProcessedBlock, minConfirmations, claimsDisabled, snapshotLoaded] = await Promise.all([
    getUtxoAddressInfo({ address: btcAddress, chain: Chain.Bitcoin }),
    getLastProcessedBlock(),
    getMinConfirmations(),
    getClaimWithProofDisabled(),
    getSnapshotLoaded(),
  ])

  const addressType = detectBtcAddressType(btcAddress)
  const supportedAddress = addressType === 'p2pkh' || addressType === 'p2wpkh'
  const btcUtxos = response.data[btcAddress]?.utxo ?? []
  const utxos = await Promise.all(
    btcUtxos.map(
      async ({ transaction_hash: txid, index: vout, block_id: blockHeight, value }): Promise<QbtcClaimUtxo> => {
        const utxo = await getOnChainUtxo({ txid, vout })
        const amount = utxo ? BigInt(utxo.entitled_amount ?? '0') : undefined
        const row = {
          txid,
          vout,
          blockHeight,
          bitcoinAmount: value,
          amount: amount === undefined ? value : Number(amount),
        }
        if (!supportedAddress || (utxo && utxo.script_pub_key?.address !== btcAddress)) {
          return { ...row, amount: 0, state: 'invalid-address' }
        }
        if (amount !== undefined && amount <= 0n) return { ...row, amount: 0, state: 'not-entitled' }
        if (claimsDisabled) return { ...row, state: 'claims-disabled' }
        if (!snapshotLoaded) return { ...row, state: 'snapshot-loading' }

        if (!utxo) {
          const wait = blockHeight > 0 ? getWait(BigInt(blockHeight), lastProcessedBlock, minConfirmations) : undefined
          return { ...row, state: 'not-indexed', ...wait }
        }

        const height = BigInt(utxo.block_height ?? '0')
        const wait =
          height === 0n || minConfirmations <= 0n ? undefined : getWait(height, lastProcessedBlock, minConfirmations)
        return wait ? { ...row, state: 'waiting', ...wait } : { ...row, state: 'claimable' }
      }
    )
  )

  return {
    utxos,
    lastProcessedBlock: lastProcessedBlock.toString(),
    bitcoinTip: response.context?.state,
    claimsDisabled,
    snapshotLoaded,
  }
}

export const getClaimableUtxos = async (input: GetClaimableUtxosInput): Promise<ClaimableUtxo[]> =>
  (await getQbtcClaimUtxos(input)).utxos
    .filter(({ state }) => state === 'claimable')
    .map(({ txid, vout, amount }) => ({ txid, vout, amount }))
