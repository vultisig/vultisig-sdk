import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { Chain } from '@vultisig/core-chain/Chain'
import { encodeRippleXAddress } from '@vultisig/core-chain/chains/ripple/address'
import { rippleKnownIssuedTokens } from '@vultisig/core-chain/chains/ripple/issuedCurrency'
import {
  CosmosSpecificSchema,
  PolkadotSpecificSchema,
  RippleSpecificSchema,
  SuiSpecificSchema,
  TonSpecificSchema,
  TransactionType,
} from '@vultisig/core-mpc/types/vultisig/keysign/v1/blockchain_specific_pb'
import type { KeysignPayload } from '@vultisig/core-mpc/types/vultisig/keysign/v1/keysign_message_pb'
import { KeysignPayloadSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/keysign_message_pb'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getUtxoChainSpecific } from '../chainSpecific/resolvers/utxo'

const {
  getChainSpecificMock,
  getCoinBalanceMock,
  getKeysignUtxoInfoMock,
  getBittensorCoinBalanceMock,
  refineKeysignUtxoMock,
  getSuiAddressBalanceSendSignDataMock,
} = vi.hoisted(() => ({
  getChainSpecificMock: vi.fn(),
  getCoinBalanceMock: vi.fn(),
  getKeysignUtxoInfoMock: vi.fn(),
  getBittensorCoinBalanceMock: vi.fn(),
  // The real UTXO refinement plans with WalletCore, which these unit tests stub
  // out, so it only records that it ran and passes the payload through.
  refineKeysignUtxoMock: vi.fn(async ({ keysignPayload }: { keysignPayload: KeysignPayload }) => keysignPayload),
  getSuiAddressBalanceSendSignDataMock: vi.fn(),
}))

vi.mock('@vultisig/core-mpc/keysign/chainSpecific', () => ({
  getChainSpecific: getChainSpecificMock,
}))
vi.mock('@vultisig/core-chain/coin/balance', () => ({
  getCoinBalance: getCoinBalanceMock,
}))
vi.mock('@vultisig/core-mpc/keysign/utxo/getKeysignUtxoInfo', () => ({
  getKeysignUtxoInfo: getKeysignUtxoInfoMock,
}))
vi.mock('@vultisig/core-chain/coin/balance/resolvers/bittensor', () => ({
  getBittensorCoinBalance: getBittensorCoinBalanceMock,
}))
vi.mock('@vultisig/core-mpc/keysign/refine/utxo', () => ({
  refineKeysignUtxo: refineKeysignUtxoMock,
}))
vi.mock('./suiAddressBalance', () => ({
  getSuiAddressBalanceSendSignData: getSuiAddressBalanceSendSignDataMock,
}))
// Wrapped, not replaced: the amount refinement runs for real unless a test
// opts out because its chain-specific fixture is not that chain's.
vi.mock('@vultisig/core-mpc/keysign/refine/amount', async importOriginal => {
  const actual = await importOriginal<typeof import('../refine/amount')>()
  return { refineKeysignAmount: vi.fn(actual.refineKeysignAmount) }
})

import { refineKeysignAmount } from '@vultisig/core-mpc/keysign/refine/amount'

import { buildSendKeysignPayload } from './build'

/** For a test whose chain-specific fixture belongs to another chain, so its fee cannot be priced. */
const skipAmountRefinementOnce = () =>
  vi.mocked(refineKeysignAmount).mockImplementationOnce(async ({ keysignPayload }) => keysignPayload)

const rippleCoin = {
  chain: Chain.Ripple,
  ticker: 'XRP',
  address: 'rSenderAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  decimals: 6,
}

const buildPayload = ({
  memo,
  receiver = 'rDestinationBBBBBBBBBBBBBBBBBBBBBB',
  destinationTag = 12345,
  omitDestinationTag = false,
  sendMaxAmount,
  coin = rippleCoin,
  amount = 1_000_000n,
}: {
  memo?: string
  receiver?: string
  destinationTag?: number
  omitDestinationTag?: boolean
  sendMaxAmount?: boolean
  coin?: Parameters<typeof buildSendKeysignPayload>[0]['coin']
  amount?: bigint
} = {}) =>
  buildSendKeysignPayload({
    coin,
    receiver,
    amount,
    memo,
    destinationTag: omitDestinationTag ? undefined : destinationTag,
    vaultId: 'vault-public-key',
    localPartyId: 'party-1',
    publicKey: null,
    hexPublicKeyOverride: `02${'ab'.repeat(32)}`,
    libType: 'DKLS',
    walletCore: {} as never,
    sendMaxAmount,
  })

const expectRippleDestinationTag = (payload: KeysignPayload, destinationTag: number) => {
  expect(payload.blockchainSpecific.case).toBe('rippleSpecific')
  if (payload.blockchainSpecific.case !== 'rippleSpecific') {
    throw new Error('Expected Ripple-specific keysign data')
  }
  expect(payload.blockchainSpecific.value.destinationTag).toBe(destinationTag)
}

describe('buildSendKeysignPayload XRP DestinationTag compatibility', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getCoinBalanceMock.mockResolvedValue(2_000_000n)
    getKeysignUtxoInfoMock.mockResolvedValue(undefined)
    getChainSpecificMock.mockImplementation(async ({ destinationTag }) => ({
      case: 'rippleSpecific',
      value: create(RippleSpecificSchema, {
        sequence: 1n,
        gas: 15n,
        lastLedgerSequence: 2n,
        destinationTag,
      }),
    }))
  })

  it('dual-writes a tag-only send into the serialized legacy memo carrier', async () => {
    const payload = await buildPayload()
    const roundTrip = fromBinary(KeysignPayloadSchema, toBinary(KeysignPayloadSchema, payload))

    expect(roundTrip.memo).toBe('12345')
    expectRippleDestinationTag(roundTrip, 12345)
  })

  it('explicitly requests a Payment instead of inferring TrustSet from the recipient', async () => {
    const payload = await buildPayload({
      coin: { ...rippleKnownIssuedTokens[0], address: rippleCoin.address },
      receiver: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De',
      amount: 1_500_000_000_000_000n,
    })

    expect(getChainSpecificMock).toHaveBeenCalledWith(
      expect.objectContaining({
        transactionType: TransactionType.RIPPLE_PAYMENT,
      })
    )
    expect(payload.coin?.isNativeToken).toBe(false)
    expect(payload.toAmount).toBe('1500000000000000')
  })

  it.each([
    {
      label: 'inexact',
      amount: 12_345_678_901_234_567n,
      message: /16 significant digits/,
    },
    { label: 'zero', amount: 0n, message: /must be positive/ },
  ])(
    'rejects an $label issued amount as bad input, before preparing a transaction for review',
    async ({ amount, message }) => {
      // A domain error rather than a bare Error so callers stop retrying and
      // surface the reason instead of a generic failure.
      const build = buildPayload({
        coin: { ...rippleKnownIssuedTokens[0], address: rippleCoin.address },
        amount,
      })

      await expect(build).rejects.toMatchObject({
        type: 'ripple-issued-currency-amount-invalid',
      })
      await expect(build).rejects.toThrow(message)
      expect(getChainSpecificMock).not.toHaveBeenCalled()
    }
  )

  it('treats the empty memo supplied by Windows as absent for tag-only dual-write', async () => {
    const payload = await buildPayload({ memo: '' })

    expect(payload.memo).toBe('12345')
    expectRippleDestinationTag(payload, 12345)
  })

  it('dual-writes a first-class zero tag without losing presence', async () => {
    const payload = await buildPayload({ destinationTag: 0 })
    const roundTrip = fromBinary(KeysignPayloadSchema, toBinary(KeysignPayloadSchema, payload))

    expect(roundTrip.memo).toBe('0')
    expectRippleDestinationTag(roundTrip, 0)
  })

  it('preserves a caller-supplied memo as independent XRPL memo data', async () => {
    const payload = await buildPayload({ memo: 'invoice 12345' })

    expect(payload.memo).toBe('invoice 12345')
    expectRippleDestinationTag(payload, 12345)
  })

  it('preserves a distinct numeric memo alongside the first-class tag', async () => {
    const payload = await buildPayload({ memo: '67890' })

    expect(payload.memo).toBe('67890')
    expectRippleDestinationTag(payload, 12345)
  })

  it('normalizes an X-address and applies its embedded tag', async () => {
    const payload = await buildPayload({
      receiver: 'XV5sbjUmgPpvXv4ixFWZ5ptAYZ6PD2q1qM6owqNbug8W6KV',
      omitDestinationTag: true,
    })

    expect(payload.toAddress).toBe('rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY')
    expect(payload.memo).toBe('495')
    expectRippleDestinationTag(payload, 495)
  })

  it('rejects a manual tag that conflicts with the X-address tag', async () => {
    await expect(
      buildPayload({
        receiver: 'XV5sbjUmgPpvXv4ixFWZ5ptAYZ6PD2q1qM6owqNbug8W6KV',
        destinationTag: 12345,
      })
    ).rejects.toMatchObject({ type: 'ripple-destination-tag-invalid' })
  })
})

describe('buildSendKeysignPayload MAX intent', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getCoinBalanceMock.mockResolvedValue(2_000_000n)
    getKeysignUtxoInfoMock.mockResolvedValue(undefined)
    getChainSpecificMock.mockResolvedValue({
      case: 'rippleSpecific',
      value: create(RippleSpecificSchema, {
        sequence: 1n,
        gas: 15n,
        lastLedgerSequence: 2n,
      }),
    })
  })

  // The chain-specific resolver records MAX rather than deriving it, so it only ever
  // knows what this builder forwards.
  it('forwards the caller MAX flag to the chain-specific resolver', async () => {
    await buildPayload({ sendMaxAmount: true })

    expect(getChainSpecificMock).toHaveBeenCalledWith(expect.objectContaining({ sendMaxAmount: true }))
  })

  it('leaves the flag unset when the caller did not pass one', async () => {
    await buildPayload()

    expect(getChainSpecificMock).toHaveBeenCalledWith(expect.objectContaining({ sendMaxAmount: undefined }))
  })

  it('builds a UTXO max payload with max intent before refinement', async () => {
    getChainSpecificMock.mockImplementationOnce(async input => ({
      case: 'utxoSpecific',
      value: await getUtxoChainSpecific({ ...input, feeSettings: { byteFee: 12n } }),
    }))

    const payload = await buildPayload({
      coin: {
        chain: Chain.Bitcoin,
        address: 'bc1qsender',
        ticker: 'BTC',
        decimals: 8,
      },
      receiver: 'bc1qrecipient',
      amount: 99_000n,
      sendMaxAmount: true,
      omitDestinationTag: true,
    })

    expect(payload.blockchainSpecific.case).toBe('utxoSpecific')
    if (payload.blockchainSpecific.case !== 'utxoSpecific') throw new Error('Expected UTXO-specific payload')
    expect(payload.blockchainSpecific.value.sendMaxAmount).toBe(true)
  })
})

// A TON memo that does not fit its cell used to be caught only in the
// signing-input resolver — after the user had reviewed and approved the
// transaction, and for a jetton only as a bare WalletCore "Internal error".
// The payload build is the last point that still has both the final amount and
// `isActiveDestination`, so it is where the check belongs.
describe('buildSendKeysignPayload TON memo capacity', () => {
  const tonAddress = 'UQCc9iCgP_b5RMJcFE5XD8zStfjtNHLhDWfUqC5m1SjSer95'

  const buildTonPayload = ({
    memo,
    amount = 5_000_000n,
    id,
    isActiveDestination = true,
  }: {
    memo: string
    amount?: bigint
    id?: string
    isActiveDestination?: boolean
  }) => {
    getChainSpecificMock.mockResolvedValue({
      case: 'tonSpecific',
      value: create(TonSpecificSchema, {
        sequenceNumber: 1n,
        expireAt: 1_800_000_000n,
        bounceable: true,
        jettonAddress: id ? 'EQCIcjES4cQET0z6nRixZ0MdvTB4u3_8triztLSrIIrDkpgJ' : '',
        isActiveDestination,
      }),
    })

    return buildSendKeysignPayload({
      coin: {
        chain: Chain.Ton,
        ticker: id ? 'USDT' : 'TON',
        address: tonAddress,
        decimals: id ? 6 : 9,
        id,
      },
      receiver: tonAddress,
      amount,
      memo,
      vaultId: 'vault-public-key',
      localPartyId: 'party-1',
      publicKey: null,
      hexPublicKeyOverride: `02${'ab'.repeat(32)}`,
      libType: 'DKLS',
      walletCore: {} as never,
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    getCoinBalanceMock.mockResolvedValue(10_000_000_000n)
    getKeysignUtxoInfoMock.mockResolvedValue(undefined)
  })

  it('keeps a native memo that fits the cell', async () => {
    const payload = await buildTonPayload({ memo: 'x'.repeat(123) })

    expect(payload.memo).toBe('x'.repeat(123))
  })

  it('rejects a native memo one byte over', async () => {
    await expect(buildTonPayload({ memo: 'x'.repeat(124) })).rejects.toThrow(/at most 123 bytes/)
  })

  it('keeps a jetton memo that fits the inline forward payload', async () => {
    const payload = await buildTonPayload({
      memo: 'x'.repeat(39),
      id: 'EQjettonMaster',
    })

    expect(payload.memo).toBe('x'.repeat(39))
  })

  it('rejects a jetton memo the native cap would have allowed, before the user ever signs', async () => {
    await expect(buildTonPayload({ memo: 'x'.repeat(40), id: 'EQjettonMaster' })).rejects.toThrow(
      /at most 39 bytes for this jetton amount/
    )
  })

  it('reads the cap from the resolved amount and destination state, not from a constant', async () => {
    await expect(
      buildTonPayload({
        memo: 'x'.repeat(39),
        amount: 10n ** 18n,
        id: 'EQjettonMaster',
      })
    ).rejects.toThrow(/at most 34 bytes/)

    const payload = await buildTonPayload({
      memo: 'x'.repeat(40),
      id: 'EQjettonMaster',
      isActiveDestination: false,
    })
    expect(payload.memo).toBe('x'.repeat(40))
  })

  // The send form retries transient build failures; bad input must not be one.
  it('raises a non-retryable BuildKeysignPayloadError', async () => {
    await expect(buildTonPayload({ memo: 'x'.repeat(124) })).rejects.toMatchObject({
      name: 'BuildKeysignPayloadError',
      type: 'ton-memo-too-long',
    })
  })
})

describe('buildSendKeysignPayload Bittensor destination existential deposit', () => {
  const sender = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty'
  const emptyDestination = '5DAAnrj7VHTznn2AWBemMuyBwZWs6FNFjdyVXUeYum3PTXFy'
  const fee = 200_000n

  const buildTaoPayload = ({
    amount,
    balance,
    allowDeath,
  }: {
    amount: bigint
    balance: bigint
    allowDeath?: boolean
  }) => {
    getChainSpecificMock.mockResolvedValue({
      case: 'polkadotSpecific',
      value: create(PolkadotSpecificSchema, {
        recentBlockHash: '0x' + 'ab'.repeat(32),
        nonce: 1n,
        currentBlockNumber: '4000000',
        specVersion: 458,
        transactionVersion: 1,
        genesisHash: '0x' + 'cd'.repeat(32),
        gas: fee,
      }),
    })
    getCoinBalanceMock.mockResolvedValue(balance)
    getBittensorCoinBalanceMock.mockResolvedValue(0n)

    return buildSendKeysignPayload({
      coin: {
        chain: Chain.Bittensor,
        ticker: 'TAO',
        address: sender,
        decimals: 9,
      },
      receiver: emptyDestination,
      amount,
      vaultId: 'vault-public-key',
      localPartyId: 'party-1',
      // Any public key turns the amount refinement on; Bittensor's fee comes
      // from the payload's gas, so nothing reads the key itself.
      publicKey: {} as never,
      hexPublicKeyOverride: 'ab'.repeat(32),
      libType: 'DKLS',
      walletCore: {} as never,
      allowDeath,
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    getKeysignUtxoInfoMock.mockResolvedValue(undefined)
  })

  // The requested amount clears the 500 rao deposit, but the balance only
  // covers fee + sender deposit + 400 rao, so refinement signs 400 — which an
  // empty destination cannot receive. The guard has to judge the signed amount.
  it('judges the refined amount, not the requested one', async () => {
    await expect(buildTaoPayload({ amount: 1_000n, balance: fee + 500n + 400n })).rejects.toMatchObject({
      name: 'BuildKeysignPayloadError',
      type: 'bittensor-destination-below-existential-deposit',
    })
    expect(getBittensorCoinBalanceMock).toHaveBeenCalledWith({
      chain: Chain.Bittensor,
      address: emptyDestination,
    })
  })

  it('forwards an explicit allow-death choice to the chain-specific resolver', async () => {
    await buildTaoPayload({
      amount: 1_000n,
      balance: fee + 500n + 600n,
      allowDeath: true,
    })

    expect(getChainSpecificMock).toHaveBeenCalledWith(expect.objectContaining({ allowDeath: true }))
  })

  it('lets a refined amount that still clears the deposit through without reading the destination', async () => {
    const payload = await buildTaoPayload({
      amount: 1_000n,
      balance: fee + 500n + 600n,
    })

    expect(payload.toAmount).toBe('600')
    expect(getBittensorCoinBalanceMock).not.toHaveBeenCalled()
  })
})

// The burn / program address list was enforced only by the SDK's vault-free
// agent prep helpers. Wallet apps build sends through this function directly,
// so a human clicking Send on the Solana System Program had no guard at all.
describe('buildSendKeysignPayload burn-address guard', () => {
  const solanaCoin = {
    chain: Chain.Solana,
    ticker: 'SOL',
    address: 'Bxp8yhH9zNwxyE4UqxP7a7hgJ5xTZfxNNft7YJJ2VRjT',
    decimals: 9,
  }
  const ethereumCoin = {
    chain: Chain.Ethereum,
    ticker: 'ETH',
    address: '0x1111111111111111111111111111111111111111',
    decimals: 18,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    getCoinBalanceMock.mockResolvedValue(10_000_000_000n)
    getKeysignUtxoInfoMock.mockResolvedValue(undefined)
    getChainSpecificMock.mockResolvedValue({
      case: 'rippleSpecific',
      value: create(RippleSpecificSchema, {
        sequence: 1n,
        gas: 15n,
        lastLedgerSequence: 2n,
      }),
    })
  })

  it('refuses a Solana send to the System Program before building anything', async () => {
    await expect(
      buildPayload({
        coin: solanaCoin,
        receiver: '11111111111111111111111111111111',
        omitDestinationTag: true,
      })
    ).rejects.toMatchObject({
      name: 'BuildKeysignPayloadError',
      type: 'dangerous-destination',
      message: expect.stringContaining('Solana System Program'),
    })

    expect(getChainSpecificMock).not.toHaveBeenCalled()
  })

  it('refuses an EVM send to the zero address', async () => {
    await expect(
      buildPayload({
        coin: ethereumCoin,
        receiver: '0x0000000000000000000000000000000000000000',
        omitDestinationTag: true,
      })
    ).rejects.toMatchObject({ type: 'dangerous-destination' })
  })

  it('does not let a Solana program id block an unrelated chain', async () => {
    skipAmountRefinementOnce()

    await expect(
      buildPayload({
        coin: ethereumCoin,
        receiver: '11111111111111111111111111111111',
        omitDestinationTag: true,
      })
    ).resolves.toBeDefined()
  })

  it('catches an XRP black-hole account even when wrapped in an X-address', async () => {
    const blackHoleXAddress = encodeRippleXAddress('rrrrrrrrrrrrrrrrrrrrrhoLvTp', 7)

    await expect(buildPayload({ receiver: blackHoleXAddress, omitDestinationTag: true })).rejects.toMatchObject({
      type: 'dangerous-destination',
      message: expect.stringContaining('black-hole'),
    })
  })

  it('still builds a send to an ordinary recipient', async () => {
    skipAmountRefinementOnce()

    const payload = await buildPayload({
      coin: solanaCoin,
      receiver: 'HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH',
      omitDestinationTag: true,
    })

    expect(payload.toAddress).toBe('HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH')
  })
})

describe('buildSendKeysignPayload Polkadot token sends', () => {
  const polkadotCoin = {
    chain: Chain.Polkadot,
    ticker: 'DOT',
    address: '14E5nqKAp3oAJcmzgs25fyAmgeNL66XceFLiTqAZkdVH5T38',
    decimals: 10,
  }
  const receiver = '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5'

  beforeEach(() => {
    vi.clearAllMocks()
    getCoinBalanceMock.mockResolvedValue(100_000_000_000n)
    getKeysignUtxoInfoMock.mockResolvedValue(undefined)
    getChainSpecificMock.mockResolvedValue({
      case: 'polkadotSpecific',
      value: create(PolkadotSpecificSchema, {
        recentBlockHash: '0x00',
        nonce: 0n,
        currentBlockNumber: '1',
        specVersion: 1,
        transactionVersion: 1,
        genesisHash: '0x00',
        gas: 1n,
      }),
    })
  })

  it('refuses a USDT send before any network call', async () => {
    await expect(
      buildPayload({
        coin: { ...polkadotCoin, id: '1984', ticker: 'USDT', decimals: 6 },
        receiver,
        amount: 1_000_000_000n,
        omitDestinationTag: true,
      })
    ).rejects.toMatchObject({ name: 'BuildKeysignPayloadError', type: 'polkadot-token-send-unsupported' })

    expect(getChainSpecificMock).not.toHaveBeenCalled()
    expect(getCoinBalanceMock).not.toHaveBeenCalled()
  })

  it('still builds a native DOT send', async () => {
    const payload = await buildPayload({
      coin: polkadotCoin,
      receiver,
      amount: 10_000_000_000n,
      omitDestinationTag: true,
    })

    expect(payload.toAmount).toBe('10000000000')
  })
})

// #1390: the MLDSA-only path signs with `publicKey: null` and a raw
// `hexPublicKeyOverride`. Refinement used to run only when a WalletCore key was
// present, so a MAX send there shipped a stale `balance - fee` uncapped.
describe('buildSendKeysignPayload refinement on the hexPublicKeyOverride path', () => {
  const qbtcGas = 7_500n

  const buildQbtcPayload = ({ amount, balance }: { amount: bigint; balance: bigint }) => {
    getCoinBalanceMock.mockResolvedValue(balance)
    getChainSpecificMock.mockResolvedValue({
      case: 'cosmosSpecific',
      value: create(CosmosSpecificSchema, { gas: qbtcGas }),
    })

    return buildSendKeysignPayload({
      coin: { chain: Chain.QBTC, ticker: 'QBTC', address: 'qbtc1sender', decimals: 8 },
      receiver: 'qbtc1receiver',
      amount,
      vaultId: 'vault-public-key',
      localPartyId: 'party-1',
      publicKey: null,
      hexPublicKeyOverride: 'ab'.repeat(32),
      libType: 'DKLS',
      walletCore: {} as never,
      sendMaxAmount: true,
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    getKeysignUtxoInfoMock.mockResolvedValue(undefined)
  })

  it('re-caps a MAX send that no longer leaves room for the fee', async () => {
    const payload = await buildQbtcPayload({ amount: 100_000n, balance: 100_000n })

    expect(payload.toAmount).toBe((100_000n - qbtcGas).toString())
  })

  it('leaves an amount that already fits untouched', async () => {
    const payload = await buildQbtcPayload({ amount: 50_000n, balance: 100_000n })

    expect(payload.toAmount).toBe('50000')
  })

  it('refuses a send whose balance cannot cover the fee', async () => {
    await expect(buildQbtcPayload({ amount: qbtcGas, balance: qbtcGas })).rejects.toMatchObject({
      name: 'BuildKeysignPayloadError',
      type: 'not-enough-funds',
    })
  })

  it('runs the UTXO refinement without a WalletCore key', async () => {
    getCoinBalanceMock.mockResolvedValue(100_000n)
    getChainSpecificMock.mockImplementationOnce(async input => ({
      case: 'utxoSpecific',
      value: await getUtxoChainSpecific({ ...input, feeSettings: { byteFee: 12n } }),
    }))

    await buildSendKeysignPayload({
      coin: { chain: Chain.Bitcoin, ticker: 'BTC', address: 'bc1qsender', decimals: 8 },
      receiver: 'bc1qrecipient',
      amount: 99_000n,
      vaultId: 'vault-public-key',
      localPartyId: 'party-1',
      publicKey: null,
      hexPublicKeyOverride: `02${'ab'.repeat(32)}`,
      libType: 'DKLS',
      walletCore: {} as never,
      sendMaxAmount: true,
    })

    expect(refineKeysignUtxoMock).toHaveBeenCalledOnce()
  })
})

describe('buildSendKeysignPayload Sui address-balance send', () => {
  const suiGasBudget = 3_000_000n
  const signSui = { case: 'signSui', value: { unsignedTxMsg: 'cHRi' } } as const

  const buildSuiPayload = ({ amount, balance }: { amount: bigint; balance: bigint }) => {
    getCoinBalanceMock.mockResolvedValue(balance)
    getChainSpecificMock.mockImplementation(async ({ keysignPayload }: { keysignPayload: KeysignPayload }) => ({
      case: 'suicheSpecific',
      value: create(SuiSpecificSchema, {
        referenceGasPrice: '100',
        gasBudget: keysignPayload.signData.case === 'signSui' ? suiGasBudget.toString() : '',
      }),
    }))

    return buildSendKeysignPayload({
      coin: { chain: Chain.Sui, ticker: 'SUI', address: `0x${'ab'.repeat(32)}`, decimals: 9 },
      receiver: `0x${'cd'.repeat(32)}`,
      amount,
      vaultId: 'vault-public-key',
      localPartyId: 'party-1',
      publicKey: null,
      hexPublicKeyOverride: 'ab'.repeat(32),
      libType: 'DKLS',
      walletCore: {} as never,
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    getKeysignUtxoInfoMock.mockResolvedValue(undefined)
    getSuiAddressBalanceSendSignDataMock.mockResolvedValue({ signData: signSui, amount: 1_000n })
  })

  it('carries the address-balance PTB to fee resolution alongside the displayed recipient and amount', async () => {
    const payload = await buildSuiPayload({ amount: 1_000n, balance: 1_000n + suiGasBudget })

    expect(payload.signData).toEqual(signSui)
    expect(payload.toAddress).toBe(`0x${'cd'.repeat(32)}`)
    expect(payload.toAmount).toBe('1000')
    expect(getChainSpecificMock.mock.calls[0][0].keysignPayload.signData).toEqual(signSui)
  })

  it('leaves a send the owned coins cover on the WalletCore path', async () => {
    getSuiAddressBalanceSendSignDataMock.mockResolvedValue(undefined)

    const payload = await buildSuiPayload({ amount: 1_000n, balance: 1_000n + suiGasBudget })

    expect(payload.signData.case).toBeUndefined()
  })

  it('retries SIP-58 funding when refined token gas exceeds every owned SUI gas coin', async () => {
    const usdcId = `0x${'ef'.repeat(32)}::usdc::USDC`
    getSuiAddressBalanceSendSignDataMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ signData: signSui, amount: 1_000n })
    getCoinBalanceMock.mockResolvedValue(1_000n)
    getChainSpecificMock.mockImplementation(async ({ keysignPayload }: { keysignPayload: KeysignPayload }) => ({
      case: 'suicheSpecific',
      value: create(SuiSpecificSchema, {
        referenceGasPrice: '100',
        gasBudget: '3450000',
        coins:
          keysignPayload.signData.case === 'signSui'
            ? []
            : [
                { coinType: usdcId, balance: '5000000', coinObjectId: '0x1', version: '1', digest: 'd1' },
                { coinType: '0x2::sui::SUI', balance: '3100000', coinObjectId: '0x2', version: '1', digest: 'd2' },
              ],
      }),
    }))

    const payload = await buildSendKeysignPayload({
      coin: { chain: Chain.Sui, id: usdcId, ticker: 'USDC', address: `0x${'ab'.repeat(32)}`, decimals: 6 },
      receiver: `0x${'cd'.repeat(32)}`,
      amount: 1_000n,
      vaultId: 'vault-public-key',
      localPartyId: 'party-1',
      publicKey: null,
      hexPublicKeyOverride: 'ab'.repeat(32),
      libType: 'DKLS',
      walletCore: {} as never,
    })

    expect(payload.signData).toEqual(signSui)
    expect(getSuiAddressBalanceSendSignDataMock).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({ skipCoinOnlyCheck: true })
    )
  })

  it('refuses rather than show an amount refinement the pre-built PTB does not carry', async () => {
    await expect(buildSuiPayload({ amount: 1_000n, balance: 999n + suiGasBudget })).rejects.toMatchObject({
      name: 'BuildKeysignPayloadError',
      type: 'not-enough-funds',
    })
  })
})
