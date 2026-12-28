/**
 * QBTCHelper fee/gas golden vectors (sdk#1366).
 *
 * QBTC bypasses WalletCore on a hand-rolled proto encoder and, until this suite, had NO test
 * driving the fee/gas-limit split of getQBTCSignedTransaction end to end. The round-7 audit
 * SUSPECTED a P0 fee/gas conflation - that `cosmosSpecific.gas` (feared to be a gas-LIMIT-shaped
 * number) was being written as the fee AMOUNT. It is NOT: the CosmosSpecific proto documents field
 * 3 `gas` as "the fee AMOUNT (not a limit)" and field 7 `gasLimit` as the per-tx limit. These
 * vectors PIN that split so a future refactor can't silently swap them, and lock the two behaviours
 * this suite also fixes: (1) the fee coin denom+amount comes from `gas`; (2) the gas limit now
 * honours field-7 `gasLimit` when set, falling back to the 300_000 default when unset.
 *
 * IMPORTANT for whoever populates field 7 next: QBTC's fee is FLAT, and that is now the rule
 * everywhere. `fee.amount = cosmosSpecific.gas` verbatim, regardless of the limit — the same
 * contract the standard-cosmos signing path follows. (It briefly did NOT: it rescaled the amount by
 * `relayedGasLimit / staticGasLimit` on the read side, which diverged the SignDoc from iOS and
 * Android and broke cross-platform TerraClassic keysigns. Any fee headroom is applied by the
 * INITIATOR before it writes field 3 — see resolveCosmosGasLimit.ts.) So field 7 is honoured as the
 * LIMIT only; it does NOT (and must not silently) re-scale the fee on any read path. QBTC is also a
 * post-quantum TESTNET (Chain.ts) - the fee posture here is low-stakes; do not re-run the P0 fire
 * drill over it.
 */
import { Buffer } from 'buffer'
import { create } from '@bufbuild/protobuf'
import { AuthInfo } from 'cosmjs-types/cosmos/tx/v1beta1/tx'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { getQbtcChainSpecific } from '../../../keysign/chainSpecific/resolvers/qbtc'
import { getQbtcFeeAmount } from '../../../keysign/fee/resolvers/qbtc'
import { CosmosSpecificSchema, TransactionType } from '../../../types/vultisig/keysign/v1/blockchain_specific_pb'
import { CoinSchema } from '../../../types/vultisig/keysign/v1/coin_pb'
import { KeysignPayloadSchema } from '../../../types/vultisig/keysign/v1/keysign_message_pb'
import { getQBTCPreSignedImageHash, getQBTCSignedTransaction } from './QBTCHelper'

const SENDER = 'qbtc1sender00000000000000000000000000000000'
const RECEIVER = 'qbtc1receiver0000000000000000000000000000000'
const MLDSA_PUBKEY_HEX = 'aa'.repeat(32)

const buildPayload = () =>
  create(KeysignPayloadSchema, {
    coin: create(CoinSchema, {
      chain: 'QBTC',
      ticker: 'QBTC',
      address: SENDER,
      decimals: 8,
      isNativeToken: true,
      hexPublicKey: MLDSA_PUBKEY_HEX,
    }),
    toAddress: RECEIVER,
    toAmount: '123456',
    memo: '',
  })

// gas = FEE AMOUNT (proto field 3), gasLimit = GAS LIMIT (proto field 7).
const buildCosmosSpecific = ({ gas, gasLimit }: { gas: bigint; gasLimit?: bigint }) =>
  create(CosmosSpecificSchema, {
    accountNumber: 7n,
    sequence: 3n,
    gas,
    gasLimit,
    transactionType: TransactionType.UNSPECIFIED,
  })

/** Decode the fee coin (denom, amount) and gas_limit out of the serialized tx's authInfo. */
const decodeFee = (serialized: string) => {
  const { tx_bytes } = JSON.parse(serialized) as { tx_bytes: string }
  // TxRaw = [ body(1), authInfo(2), signature(3) ]; pull field 2 (authInfo) then decode it.
  const txRaw = new Uint8Array(Buffer.from(tx_bytes, 'base64'))
  const authInfoBytes = extractProtoField(txRaw, 2)
  const authInfo = AuthInfo.decode(authInfoBytes)
  const feeCoin = authInfo.fee?.amount?.[0]
  return {
    denom: feeCoin?.denom,
    amount: feeCoin?.amount,
    gasLimit: authInfo.fee?.gasLimit?.toString(),
  }
}

/** Minimal length-delimited proto field reader for a top-level field number (fields are wire-type 2). */
const extractProtoField = (bytes: Uint8Array, field: number): Uint8Array => {
  let i = 0
  while (i < bytes.length) {
    const tag = bytes[i]!
    const fieldNo = tag >> 3
    i += 1
    // read length varint
    let len = 0
    let shift = 0
    while (true) {
      const b = bytes[i]!
      len |= (b & 0x7f) << shift
      i += 1
      if ((b & 0x80) === 0) break
      shift += 7
    }
    if (fieldNo === field) return bytes.slice(i, i + len)
    i += len
  }
  throw new Error(`proto field ${field} not found`)
}

const SIGNATURES = (
  payload: ReturnType<typeof buildPayload>,
  cosmosSpecific: ReturnType<typeof buildCosmosSpecific>
) => {
  const [hash] = getQBTCPreSignedImageHash({ keysignPayload: payload, cosmosSpecific })
  const hashHex = Buffer.from(hash!).toString('hex')
  return { [hashHex]: { msg: '', r: '', s: '', der_signature: '55'.repeat(64) } }
}

describe('QBTCHelper — fee/gas split golden vectors (sdk#1366)', () => {
  it('writes cosmosSpecific.gas as the fee AMOUNT (not the gas limit) for a MsgSend', () => {
    const payload = buildPayload()
    const cosmosSpecific = buildCosmosSpecific({ gas: 2500n })
    const { serialized } = getQBTCSignedTransaction({
      keysignPayload: payload,
      cosmosSpecific,
      signatures: SIGNATURES(payload, cosmosSpecific),
    })

    const fee = decodeFee(serialized)
    expect(fee.denom).toBe('qbtc')
    expect(fee.amount).toBe('2500') // the fee amount == cosmosSpecific.gas, NOT a 300k-shaped limit
  })

  it('defaults the gas LIMIT to 300000 when field-7 gasLimit is unset', () => {
    const payload = buildPayload()
    const cosmosSpecific = buildCosmosSpecific({ gas: 2500n }) // no gasLimit
    const { serialized } = getQBTCSignedTransaction({
      keysignPayload: payload,
      cosmosSpecific,
      signatures: SIGNATURES(payload, cosmosSpecific),
    })

    expect(decodeFee(serialized).gasLimit).toBe('300000')
  })

  it('honours field-7 gasLimit when set (a QBTC tx needing more headroom is no longer capped at 300000)', () => {
    const payload = buildPayload()
    const cosmosSpecific = buildCosmosSpecific({ gas: 2500n, gasLimit: 550000n })
    const { serialized } = getQBTCSignedTransaction({
      keysignPayload: payload,
      cosmosSpecific,
      signatures: SIGNATURES(payload, cosmosSpecific),
    })

    const fee = decodeFee(serialized)
    // The fee stays == cosmosSpecific.gas even as the limit grows, matching every other cosmos
    // signing path; see the file docstring. Field 7 is honoured as the LIMIT only - no read path
    // may silently re-scale the fee, or co-signers build different SignDocs.
    expect(fee.amount).toBe('2500')
    expect(fee.gasLimit).toBe('550000') // limit now tracks field-7 gasLimit
  })

  it('falls back to 300000 when field-7 gasLimit is an explicit 0 (proto3 would elide it → invalid zero-gas tx)', () => {
    // Field 7 is `optional uint64`, so 0n is a representable value distinct from unset. Without the
    // `> 0n` guard in buildQBTCAuthInfo, protoVarint(2, 0n) elides gas_limit entirely and the tx
    // signs with zero gas (invalid). The guard coerces 0n (and any non-positive) back to the default.
    const payload = buildPayload()
    const cosmosSpecific = buildCosmosSpecific({ gas: 2500n, gasLimit: 0n })
    const { serialized } = getQBTCSignedTransaction({
      keysignPayload: payload,
      cosmosSpecific,
      signatures: SIGNATURES(payload, cosmosSpecific),
    })

    const fee = decodeFee(serialized)
    expect(fee.amount).toBe('2500')
    expect(fee.gasLimit).toBe('300000')
  })
})

describe('QBTC native send fee pricing', () => {
  afterEach(() => vi.unstubAllGlobals())

  const mockNode = (minimumGasPrice: string) => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/cosmos/auth/v1beta1/accounts/')) {
        return Response.json({ account: { address: SENDER, account_number: '7', sequence: '3' } })
      }
      if (url.endsWith('/blocks/latest')) {
        return Response.json({ block: { header: { height: '12345', time: '2026-07-16T00:00:00.000Z' } } })
      }
      if (url.endsWith('/node/v1beta1/config')) {
        return Response.json({ minimum_gas_price: minimumGasPrice })
      }
      throw new Error(`Unexpected RPC request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchImpl)
    return fetchImpl
  }

  it.each([
    ['0.002500000000000000qbtc', 750n],
    ['0.0001qbtc', 750n],
    ['', 7500n],
  ])('quotes and signs the same amount for gas price "%s"', async (minimumGasPrice, expectedFee) => {
    mockNode(minimumGasPrice)
    const payload = buildPayload()
    const walletCore = {} as never
    const cosmosSpecific = await getQbtcChainSpecific({ keysignPayload: payload, walletCore })
    payload.blockchainSpecific = { case: 'cosmosSpecific', value: cosmosSpecific }

    expect(getQbtcFeeAmount({ keysignPayload: payload, walletCore })).toBe(expectedFee)
    expect(cosmosSpecific.gasLimit).toBe(300_000n)

    const { serialized } = getQBTCSignedTransaction({
      keysignPayload: payload,
      cosmosSpecific,
      signatures: SIGNATURES(payload, cosmosSpecific),
    })
    expect(decodeFee(serialized)).toEqual({ denom: 'qbtc', amount: expectedFee.toString(), gasLimit: '300000' })
  })

  it.each([TransactionType.VOTE, TransactionType.IBC_TRANSFER])(
    'keeps the previous fee for transaction type %s',
    async transactionType => {
      const fetchImpl = mockNode('0.0025qbtc')
      const cosmosSpecific = await getQbtcChainSpecific({
        keysignPayload: buildPayload(),
        walletCore: {} as never,
        transactionType,
      })

      expect(cosmosSpecific.gas).toBe(7500n)
      expect(cosmosSpecific.gasLimit).toBeUndefined()
      expect(fetchImpl).not.toHaveBeenCalledWith(expect.stringContaining('/node/v1beta1/config'), expect.anything())
    }
  )
})
