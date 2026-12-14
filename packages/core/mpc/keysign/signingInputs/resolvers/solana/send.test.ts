import { create } from '@bufbuild/protobuf'
import { initWasm, type WalletCore } from '@trustwallet/wallet-core'
import { Chain } from '@vultisig/core-chain/Chain'
import { CoinSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/coin_pb'
import { KeysignPayloadSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/keysign_message_pb'
import { SolanaSpecificSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/blockchain_specific_pb'
import { beforeAll, describe, expect, it } from 'vitest'

import { getSolanaSendSigningInput } from './send'

const RECEIVER = 'GogodXVKU6KfeZiSR9oybanGGZXRuQ34ogb2i3f3WvYi'
const SENDER = '2rMJcuWtp29QSMNKZucumuznhq9gMPBvw98ZcGDfnJxa'
const MEMO = 'add:sol.sol:thor1lhufh0mwasa0lk9udppdegmvnkgqt08f0m9p5g'
const BLOCKHASH = '44jzmJEahEFTHexSNLkLfXXXyKggtpT2jJuJ3hdCBbsB'
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const FROM_ATA = '7uQp24mcoUe9MxPCabwq8b13mFrjVXfh2ZvYqsVYKkpd'
const TO_ATA = '4XqMxvLmUMxR1L6r7XZ5GnWy3Pna7BUuzrcLvm5Twr2T'

const buildSolanaSpecific = (priorityFee = '1000000', computeLimit = '100000') =>
  create(SolanaSpecificSchema, {
    recentBlockHash: BLOCKHASH,
    priorityFee,
    computeLimit,
  })

const buildPayload = ({
  contractAddress,
  fromTokenAssociatedAddress,
  toTokenAssociatedAddress,
  priorityFee,
  computeLimit,
}: {
  contractAddress?: string
  fromTokenAssociatedAddress?: string
  toTokenAssociatedAddress?: string
  priorityFee?: string
  computeLimit?: string
}) => {
  const solanaSpecific = buildSolanaSpecific(priorityFee, computeLimit)
  if (fromTokenAssociatedAddress) {
    solanaSpecific.fromTokenAssociatedAddress = fromTokenAssociatedAddress
  }
  if (toTokenAssociatedAddress) {
    solanaSpecific.toTokenAssociatedAddress = toTokenAssociatedAddress
  }

  return create(KeysignPayloadSchema, {
    coin: create(CoinSchema, {
      chain: Chain.Solana,
      ticker: contractAddress ? 'USDC' : 'SOL',
      address: SENDER,
      decimals: 6,
      contractAddress: contractAddress ?? '',
      isNativeToken: !contractAddress,
    }),
    toAddress: RECEIVER,
    toAmount: '1000000',
    memo: MEMO,
    blockchainSpecific: {
      case: 'solanaSpecific',
      value: solanaSpecific,
    },
  })
}

describe('getSolanaSendSigningInput memo handling', () => {
  let walletCore: WalletCore

  beforeAll(async () => {
    walletCore = await initWasm()
  })

  it('sets memo on native SOL transfer', () => {
    const input = getSolanaSendSigningInput({
      keysignPayload: buildPayload({}),
      walletCore,
    })

    expect(input.transferTransaction?.memo).toBe(MEMO)
  })

  it('sets memo on SPL token transfer when both ATAs are present', () => {
    const input = getSolanaSendSigningInput({
      keysignPayload: buildPayload({
        contractAddress: USDC_MINT,
        fromTokenAssociatedAddress: FROM_ATA,
        toTokenAssociatedAddress: TO_ATA,
      }),
      walletCore,
    })

    expect(input.tokenTransferTransaction?.memo).toBe(MEMO)
  })

  it('sets memo on SPL create-and-transfer when recipient ATA is missing', () => {
    const input = getSolanaSendSigningInput({
      keysignPayload: buildPayload({
        contractAddress: USDC_MINT,
        fromTokenAssociatedAddress: FROM_ATA,
      }),
      walletCore,
    })

    expect(input.createAndTransferTokenTransaction?.memo).toBe(MEMO)
  })
})

describe('getSolanaSendSigningInput priority fee plumbing', () => {
  let walletCore: WalletCore

  beforeAll(async () => {
    walletCore = await initWasm()
  })

  it('passes chainSpecific.priorityFee through as setComputeUnitPrice arg', () => {
    const input = getSolanaSendSigningInput({
      keysignPayload: buildPayload({ priorityFee: '5000000' }),
      walletCore,
    })

    expect(input.priorityFeePrice?.price?.toString()).toBe('5000000')
  })

  it('floors priorityFee at solanaConfig.priorityFeePrice when below', () => {
    const input = getSolanaSendSigningInput({
      keysignPayload: buildPayload({ priorityFee: '100' }),
      walletCore,
    })

    expect(input.priorityFeePrice?.price?.toString()).toBe('1000000')
  })

  it('falls back to floor when priorityFee is empty', () => {
    const input = getSolanaSendSigningInput({
      keysignPayload: buildPayload({ priorityFee: '' }),
      walletCore,
    })

    expect(input.priorityFeePrice?.price?.toString()).toBe('1000000')
  })

  // sdk#1200: priorityFeePrice is a uint64 proto field; an out-of-range
  // priorityFee must throw rather than silently two's-complement-wrap.
  it('throws instead of silently wrapping an out-of-uint64-range priorityFee', () => {
    expect(() =>
      getSolanaSendSigningInput({
        keysignPayload: buildPayload({ priorityFee: (1n << 64n).toString() }),
        walletCore,
      })
    ).toThrow(/out of uint64 range/)
  })

  it.each([
    { label: 'priorityFee at ceiling', opts: { priorityFee: '100000000' }, throws: false },
    { label: 'priorityFee above ceiling', opts: { priorityFee: '100000001' }, throws: /priority fee price.*exceeds/ },
    { label: 'computeLimit at ceiling', opts: { computeLimit: '1400000' }, throws: false },
    { label: 'computeLimit above ceiling', opts: { computeLimit: '1400001' }, throws: /compute unit limit.*exceeds/ },
  ])('$label', ({ opts, throws }) => {
    const run = () => getSolanaSendSigningInput({ keysignPayload: buildPayload(opts), walletCore })
    if (throws) expect(run).toThrow(throws)
    else expect(run).not.toThrow()
  })
})

describe.each([
  ['native', {}],
  [
    'token transfer',
    { contractAddress: USDC_MINT, fromTokenAssociatedAddress: FROM_ATA, toTokenAssociatedAddress: TO_ATA },
  ],
  ['create and transfer', { contractAddress: USDC_MINT, fromTokenAssociatedAddress: FROM_ATA }],
] as const)('Solana %s amount validation', (_name, options) => {
  let walletCore: WalletCore
  beforeAll(async () => {
    walletCore = await initWasm()
  })

  it.each(['', ' ', '\t\n', '0x10', '+1', '-1', '-0', '1.5', '1e3'])('rejects malformed amount %j', toAmount => {
    const keysignPayload = buildPayload(options)
    keysignPayload.toAmount = toAmount
    expect(() => getSolanaSendSigningInput({ keysignPayload, walletCore })).toThrow(/decimal/)
  })

  it('preserves the full unsigned uint64 amount', () => {
    const keysignPayload = buildPayload(options)
    keysignPayload.toAmount = '18446744073709551615'
    const input = getSolanaSendSigningInput({ keysignPayload, walletCore })
    const amount =
      input.transferTransaction?.value ??
      input.tokenTransferTransaction?.amount ??
      input.createAndTransferTokenTransaction?.amount
    expect(amount?.toString()).toBe(keysignPayload.toAmount)
  })

  it('rejects uint64 overflow', () => {
    const keysignPayload = buildPayload(options)
    keysignPayload.toAmount = '18446744073709551616'
    expect(() => getSolanaSendSigningInput({ keysignPayload, walletCore })).toThrow(/uint64/)
  })
})
