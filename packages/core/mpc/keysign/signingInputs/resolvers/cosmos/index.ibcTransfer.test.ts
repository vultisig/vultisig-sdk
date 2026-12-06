import { Buffer } from 'buffer'

import { create } from '@bufbuild/protobuf'
import { Chain } from '@vultisig/core-chain/Chain'
import { initWasm, type WalletCore } from '@trustwallet/wallet-core'
import {
  CosmosIbcDenomTraceSchema,
  CosmosSpecificSchema,
  TransactionType,
} from '@vultisig/core-mpc/types/vultisig/keysign/v1/blockchain_specific_pb'
import { CoinSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/coin_pb'
import { KeysignPayloadSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/keysign_message_pb'
import { shouldBePresent } from '@vultisig/lib-utils/assert/shouldBePresent'
import { beforeAll, describe, expect, it } from 'vitest'

import { getCosmosSigningInputs } from './index'

// COSMOS-01 / COSMOS-03: an ibc-enabled Cosmos chain's IBC_TRANSFER
// resolver must refuse to build a no-timeout MsgTransfer (missing
// ibcDenomTraces => timeoutTimestamp falls back to 0, and
// timeoutHeight is always {0,0} here) and must refuse a malformed
// sourceChannel parsed out of the memo.
describe('getCosmosSigningInputs IBC transfer guards', () => {
  let walletCore: WalletCore
  let sender: string
  let recipient: string
  let publicKeyHex: string

  beforeAll(async () => {
    walletCore = await initWasm()

    const privateKey = shouldBePresent(walletCore.PrivateKey.createWithData(new Uint8Array(32).fill(1)))
    const recipientPrivateKey = shouldBePresent(walletCore.PrivateKey.createWithData(new Uint8Array(32).fill(2)))
    const publicKey = privateKey.getPublicKeySecp256k1(false)
    const recipientPublicKey = recipientPrivateKey.getPublicKeySecp256k1(false)

    sender = walletCore.AnyAddress.createWithPublicKey(publicKey, walletCore.CoinType.cosmos).description()
    recipient = walletCore.AnyAddress.createWithPublicKey(recipientPublicKey, walletCore.CoinType.cosmos).description()
    publicKeyHex = Buffer.from(publicKey.data()).toString('hex')
  })

  const buildPayload = ({
    memo,
    ibcDenomTraces,
    accountNumber = 7n,
    sequence = 3n,
    gasLimit,
  }: {
    memo: string
    ibcDenomTraces?: { path: string; baseDenom: string; latestBlock: string }
    accountNumber?: bigint
    sequence?: bigint
    gasLimit?: bigint
  }) =>
    create(KeysignPayloadSchema, {
      coin: create(CoinSchema, {
        chain: Chain.Cosmos,
        ticker: 'ATOM',
        address: sender,
        contractAddress: '',
        decimals: 6,
        isNativeToken: true,
        hexPublicKey: publicKeyHex,
      }),
      toAddress: recipient,
      toAmount: '12345',
      memo,
      blockchainSpecific: {
        case: 'cosmosSpecific',
        value: create(CosmosSpecificSchema, {
          accountNumber,
          sequence,
          gas: 2500n,
          gasLimit,
          transactionType: TransactionType.IBC_TRANSFER,
          ibcDenomTraces: ibcDenomTraces ? create(CosmosIbcDenomTraceSchema, ibcDenomTraces) : undefined,
        }),
      },
    })

  it('refuses to build a no-timeout MsgTransfer when ibcDenomTraces is missing (COSMOS-01)', () => {
    expect(() =>
      getCosmosSigningInputs({
        keysignPayload: buildPayload({ memo: 'transfer:channel-141' }),
        walletCore,
      })
    ).toThrow(/refusing to build a no-timeout MsgTransfer/)
  })

  it('refuses to build when ibcDenomTraces.latestBlock is present but empty (COSMOS-01)', () => {
    expect(() =>
      getCosmosSigningInputs({
        keysignPayload: buildPayload({
          memo: 'transfer:channel-141',
          ibcDenomTraces: { path: 'transfer/channel-141', baseDenom: 'uatom', latestBlock: '' },
        }),
        walletCore,
      })
    ).toThrow(/refusing to build a no-timeout MsgTransfer/)
  })

  it('builds successfully with a non-zero timeout when the denom trace is present (regression guard)', async () => {
    const [input] = await getCosmosSigningInputs({
      keysignPayload: buildPayload({
        memo: 'transfer:channel-141',
        ibcDenomTraces: { path: 'transfer/channel-141', baseDenom: 'uatom', latestBlock: '12345_1751328000000000000' },
      }),
      walletCore,
    })

    const transfer = input.messages[0].transferTokensMessage
    expect(transfer).toBeDefined()
    expect(transfer!.sourceChannel).toBe('channel-141')
    expect(shouldBePresent(transfer!.timeoutTimestamp).toString()).toBe('1751328000000000000')
    expect(shouldBePresent(transfer!.timeoutTimestamp).isZero()).toBe(false)
    expect(input.memo).toBe('')
  })

  it('signs only the optional user memo and preserves embedded colons', async () => {
    const [input] = await getCosmosSigningInputs({
      keysignPayload: buildPayload({
        memo: `Osmosis:channel-141:${recipient}:exchange:deposit:42`,
        ibcDenomTraces: {
          path: 'transfer/channel-141',
          baseDenom: 'uatom',
          latestBlock: '12345_1751328000000000000',
        },
      }),
      walletCore,
    })

    expect(input.messages[0].transferTokensMessage?.sourceChannel).toBe('channel-141')
    expect(input.memo).toBe('exchange:deposit:42')
  })

  it.each([
    ['missing channel', () => `Osmosis::${recipient}`],
    ['malformed channel', () => `Osmosis:channel-x:${recipient}`],
  ])('refuses an Osmosis routing memo with a %s', (_, buildMemo) => {
    expect(() =>
      getCosmosSigningInputs({
        keysignPayload: buildPayload({
          memo: buildMemo(),
          ibcDenomTraces: {
            path: 'transfer/channel-141',
            baseDenom: 'uatom',
            latestBlock: '12345_1751328000000000000',
          },
        }),
        walletCore,
      })
    ).toThrow(/well-formed source channel/)
  })

  it('preserves uint64 account identifiers above the JavaScript safe-integer range', async () => {
    const accountNumber = 9_007_199_254_740_993n
    const sequence = 18_446_744_073_709_551_615n
    const [input] = await getCosmosSigningInputs({
      keysignPayload: buildPayload({
        memo: 'transfer:channel-141',
        ibcDenomTraces: {
          path: 'transfer/channel-141',
          baseDenom: 'uatom',
          latestBlock: '12345_1751328000000000000',
        },
        accountNumber,
        sequence,
      }),
      walletCore,
    })

    expect(input.accountNumber.toString()).toBe(accountNumber.toString())
    expect(input.sequence.toString()).toBe(sequence.toString())
    expect(input.accountNumber.unsigned).toBe(true)
    expect(input.sequence.unsigned).toBe(true)
  })

  it('refuses to build when the memo channel is malformed (COSMOS-03)', () => {
    expect(() =>
      getCosmosSigningInputs({
        keysignPayload: buildPayload({
          memo: 'transfer:not-a-channel',
          ibcDenomTraces: {
            path: 'transfer/channel-141',
            baseDenom: 'uatom',
            latestBlock: '12345_1751328000000000000',
          },
        }),
        walletCore,
      })
    ).toThrow(/well-formed source channel/)
  })

  it('refuses to build when the memo has no channel segment at all (COSMOS-03)', () => {
    expect(() =>
      getCosmosSigningInputs({
        keysignPayload: buildPayload({
          memo: 'transfer',
          ibcDenomTraces: {
            path: 'transfer/channel-141',
            baseDenom: 'uatom',
            latestBlock: '12345_1751328000000000000',
          },
        }),
        walletCore,
      })
    ).toThrow(/well-formed source channel/)
  })

  describe('COSMOS-02: IBC gas headroom is relayed, never re-derived here', () => {
    // Cosmos static gas limit is 200_000, static gas (fee AMOUNT) is 2500 in buildPayload.
    // The initiator widens the limit to 200_000 × IBC_GAS_MULTIPLIER and prices
    // `gas` for it (getCosmosChainSpecific). This resolver only honors what it
    // is handed — applying a multiplier here would produce a SignDoc that iOS
    // and Android, which have no such rule, cannot reproduce.
    it('signs the initiator-widened IBC gas limit with the fee amount verbatim', async () => {
      const [input] = await getCosmosSigningInputs({
        keysignPayload: buildPayload({
          memo: 'transfer:channel-141',
          gasLimit: 400_000n,
          ibcDenomTraces: {
            path: 'transfer/channel-141',
            baseDenom: 'uatom',
            latestBlock: '12345_1751328000000000000',
          },
        }),
        walletCore,
      })

      expect(input.fee?.gas?.toString()).toBe('400000')
      expect(input.fee?.amounts?.[0]?.amount).toBe('2500')
    })

    it('falls back to the static limit for an IBC transfer with no relayed limit (mobile-initiated payload)', async () => {
      const [input] = await getCosmosSigningInputs({
        keysignPayload: buildPayload({
          memo: 'Osmosis:channel-141:osmo1abc:{"forward":{"receiver":"osmo1abc","port":"transfer","channel":"channel-42"}}',
          ibcDenomTraces: {
            path: 'transfer/channel-141',
            baseDenom: 'uatom',
            latestBlock: '12345_1751328000000000000',
          },
        }),
        walletCore,
      })

      expect(input.fee?.gas?.toString()).toBe('200000')
      expect(input.fee?.amounts?.[0]?.amount).toBe('2500')
    })

    it('does NOT apply the IBC multiplier to a plain (non-IBC) send on the same ibc-enabled chain', async () => {
      const plainSendPayload = create(KeysignPayloadSchema, {
        coin: create(CoinSchema, {
          chain: Chain.Cosmos,
          ticker: 'ATOM',
          address: sender,
          contractAddress: '',
          decimals: 6,
          isNativeToken: true,
          hexPublicKey: publicKeyHex,
        }),
        toAddress: recipient,
        toAmount: '12345',
        memo: 'plain send, no multiplier',
        blockchainSpecific: {
          case: 'cosmosSpecific',
          value: create(CosmosSpecificSchema, {
            accountNumber: 7n,
            sequence: 3n,
            gas: 2500n,
            transactionType: TransactionType.UNSPECIFIED,
          }),
        },
      })

      const [input] = await getCosmosSigningInputs({ keysignPayload: plainSendPayload, walletCore })

      expect(input.fee?.gas?.toString()).toBe('200000')
      expect(input.fee?.amounts?.[0]?.amount).toBe('2500')
    })
  })
})
