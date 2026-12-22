import { Chain } from '@vultisig/core-chain/Chain'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockBuildSendKeysignPayload, mockGetPublicKey, mockIsValidRecipient, mockGetWalletCore } = vi.hoisted(() => ({
  mockBuildSendKeysignPayload: vi.fn(),
  mockGetPublicKey: vi.fn(),
  mockIsValidRecipient: vi.fn(),
  mockGetWalletCore: vi.fn(),
}))

vi.mock('@vultisig/core-mpc/keysign/send/build', () => ({
  buildSendKeysignPayload: mockBuildSendKeysignPayload,
}))
vi.mock('@vultisig/core-chain/publicKey/getPublicKey', () => ({
  getPublicKey: mockGetPublicKey,
}))
vi.mock('@vultisig/core-chain/utils/isValidRecipient', () => ({
  isValidRecipient: mockIsValidRecipient,
}))
vi.mock('@/context/wasmRuntime', () => ({
  getWalletCore: mockGetWalletCore,
}))

import { prepareSendTxFromKeys } from '@/tools/prep/send'
import type { VaultIdentity } from '@/tools/prep/types'
import { VaultBase } from '@/vault/VaultBase'
import { VaultErrorCode } from '@/vault/VaultError'

/** Hex ML-DSA public keys by FIPS 204 size: 1952 bytes for ML-DSA-65, 1312 for ML-DSA-44. */
const mldsa65PublicKey = 'ab'.repeat(1952)
const mldsa44PublicKey = 'ab'.repeat(1312)

const baseIdentity: VaultIdentity = {
  ecdsaPublicKey: '02ecdsa-public-key',
  eddsaPublicKey: 'eddsa-public-key',
  hexChainCode: 'deadbeef',
  localPartyId: 'iPhone-A1B2',
  libType: 'DKLS',
}

const mockWalletCore = { __mock: 'walletCore' }
const mockPublicKey = { __mock: 'publicKey' }
const mockPayload = { __mock: 'payload' }
const solanaPda = 'BnJQssQwsYPcNb2RrW5SP1kVxijMqsA9VVQX1U1p4kkp'
const checksummedEvmAddress = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
const digitTypoEvmAddress = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAee'

describe('prepareSendTxFromKeys', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetWalletCore.mockResolvedValue(mockWalletCore)
    mockIsValidRecipient.mockReturnValue(true)
    mockGetPublicKey.mockReturnValue(mockPublicKey)
    mockBuildSendKeysignPayload.mockResolvedValue(mockPayload)
  })

  it.each([
    [Chain.Bittensor, '5C4hrfjw9DjXZTzV3MwzrrAr9P1MJhSrvWGWqi1eSuyUpnhM'],
    [Chain.Polkadot, '111111111111111111111111111111111HC1'],
  ])('rejects the %s zero account before resolving keys or building a payload', async (chain, receiver) => {
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: { chain, address: 'sender', decimals: 9, ticker: 'TEST' },
        receiver,
        amount: 1n,
      })
    ).rejects.toThrow(/zero account/)
    expect(mockGetPublicKey).not.toHaveBeenCalled()
    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('passes publicKey: null and hexPublicKeyOverride for QBTC (MLDSA chain)', async () => {
    const identity: VaultIdentity = {
      ...baseIdentity,
      publicKeyMldsa: mldsa65PublicKey,
    }

    await prepareSendTxFromKeys(identity, {
      coin: {
        chain: Chain.QBTC,
        address: 'qbtc-from',
        decimals: 8,
        ticker: 'QBTC',
      } as any,
      receiver: 'qbtc-to',
      amount: 100n,
    })

    expect(mockGetPublicKey).not.toHaveBeenCalled()
    expect(mockBuildSendKeysignPayload).toHaveBeenCalledTimes(1)
    const call = mockBuildSendKeysignPayload.mock.calls[0][0]
    expect(call.publicKey).toBeNull()
    expect(call.hexPublicKeyOverride).toBe(mldsa65PublicKey)
    expect(call.vaultId).toBe(identity.ecdsaPublicKey)
    expect(call.localPartyId).toBe(identity.localPartyId)
    expect(call.libType).toBe(identity.libType)
  })

  it('rejects when amount is zero', async () => {
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: {
          chain: Chain.Ethereum,
          address: '0xfrom',
          decimals: 18,
          ticker: 'ETH',
        } as any,
        receiver: '0xto',
        amount: 0n,
      })
    ).rejects.toThrow('Amount must be greater than zero')

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('rejects a Bitcoin recipient amount below the chain dust floor', async () => {
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: { chain: Chain.Bitcoin, address: 'bc1qsender', decimals: 8, ticker: 'BTC' },
        receiver: 'bc1qrecipient',
        amount: 545n,
      })
    ).rejects.toMatchObject({
      code: VaultErrorCode.InvalidAmount,
      message: 'Minimum send amount is 0.00000546 BTC. Bitcoin requires this to prevent spam.',
    })

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it.each([
    [Chain.Bitcoin, 'BTC', 8, 546n],
    [Chain.Litecoin, 'LTC', 8, 2_940n],
    [Chain.Dogecoin, 'DOGE', 8, 1_000_000n],
  ])('builds a %s send whose recipient amount equals the chain dust floor', async (chain, ticker, decimals, amount) => {
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: { chain, address: 'sender', decimals, ticker },
        receiver: 'recipient',
        amount,
      })
    ).resolves.toBe(mockPayload)
  })

  it.each([
    [Chain.Litecoin, 'LTC', 2_939n, '0.0000294 LTC'],
    [Chain.Dogecoin, 'DOGE', 999_999n, '0.01 DOGE'],
  ])('rejects a %s recipient amount one unit below its chain dust floor', async (chain, ticker, amount, floor) => {
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: { chain, address: 'sender', decimals: 8, ticker },
        receiver: 'recipient',
        amount,
      })
    ).rejects.toMatchObject({
      code: VaultErrorCode.InvalidAmount,
      message: `Minimum send amount is ${floor}. ${chain} requires this to prevent spam.`,
    })

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it.each([
    ['legacy P2PKH', '1BoatSLRHtKNngkdXEeobR76b53LETtpyT'],
    ['P2SH', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'],
  ])('uses the per-chain floor for a Bitcoin %s recipient', async (_scriptType, receiver) => {
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: { chain: Chain.Bitcoin, address: 'bc1qsender', decimals: 8, ticker: 'BTC' },
        receiver,
        amount: 100n,
      })
    ).rejects.toMatchObject({
      code: VaultErrorCode.InvalidAmount,
      message: 'Minimum send amount is 0.00000546 BTC. Bitcoin requires this to prevent spam.',
    })
  })

  it('does not apply the UTXO dust floor to a one-wei EVM send', async () => {
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: { chain: Chain.Ethereum, address: '0xfrom', decimals: 18, ticker: 'ETH' } as any,
        receiver: '0xto',
        amount: 1n,
      })
    ).resolves.toBe(mockPayload)
  })

  it('rejects a resolved Bitcoin MAX amount below the chain dust floor', async () => {
    const coin = { chain: Chain.Bitcoin, address: 'bc1qsender', decimals: 8, ticker: 'BTC' }
    const stub = {
      resolveTokenInfo: () => ({ decimals: 8, ticker: 'BTC', contractAddress: undefined }),
      buildAccountCoin: () => coin,
      address: async () => coin.address,
      getMaxSendAmount: async () => ({ balance: 1_000n, fee: 455n, maxSendable: 545n }),
      prepareSendTx: (params: Parameters<typeof prepareSendTxFromKeys>[1]) =>
        prepareSendTxFromKeys(baseIdentity, params),
      transactionBuilder: { estimateSendFee: async () => 455n },
      formatUnits: (value: bigint) => value.toString(),
    }

    await expect(
      VaultBase.prototype.send.call(stub as never, {
        chain: Chain.Bitcoin,
        to: 'bc1qrecipient',
        amount: 'max',
        dryRun: true,
      })
    ).rejects.toMatchObject({
      code: VaultErrorCode.InvalidAmount,
      message: 'Minimum send amount is 0.00000546 BTC. Bitcoin requires this to prevent spam.',
    })

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('rejects when receiver address is invalid', async () => {
    mockIsValidRecipient.mockReturnValue(false)

    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: {
          chain: Chain.Ethereum,
          address: '0xfrom',
          decimals: 18,
          ticker: 'ETH',
        } as any,
        receiver: 'not-an-address',
        amount: 1n,
      })
    ).rejects.toThrow('Invalid receiver address for chain Ethereum: not-an-address')

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('includes the EIP-55 hint when a mixed-case Ethereum receiver fails validation', async () => {
    mockIsValidRecipient.mockReturnValue(false)

    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: {
          chain: Chain.Ethereum,
          address: checksummedEvmAddress,
          decimals: 18,
          ticker: 'ETH',
        },
        receiver: digitTypoEvmAddress,
        amount: 1n,
      })
    ).rejects.toThrow(/EIP-55 checksum mismatch/u)

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('does not reject a lowercase Ethereum receiver during validation', async () => {
    const receiver = checksummedEvmAddress.toLowerCase()

    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: {
          chain: Chain.Ethereum,
          address: receiver,
          decimals: 18,
          ticker: 'ETH',
        },
        receiver,
        amount: 1n,
      })
    ).resolves.toBe(mockPayload)
  })

  it.each([
    ['native SOL', undefined],
    ['SPL token', '7v54NWdBtkjuAFJrLGsS2SXnuk8nKam81mZJeeYxVFi9'],
  ])('rejects an off-curve Solana recipient before building a %s payload', async (_label, id) => {
    mockIsValidRecipient.mockReturnValue(false)

    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: {
          chain: Chain.Solana,
          address: 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB',
          decimals: id === undefined ? 9 : 6,
          ticker: id === undefined ? 'SOL' : 'TOKEN',
          ...(id === undefined ? {} : { id }),
        } as any,
        receiver: solanaPda,
        amount: 1n,
      })
    ).rejects.toThrow(`Invalid receiver address for chain Solana: ${solanaPda}`)

    expect(mockIsValidRecipient).toHaveBeenCalledWith({
      chain: Chain.Solana,
      address: solanaPda,
      walletCore: mockWalletCore,
    })
    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('uses the explicit walletCore override and does not call the global getWalletCore', async () => {
    const overrideWalletCore = { __mock: 'override-walletCore' }

    await prepareSendTxFromKeys(
      baseIdentity,
      {
        coin: {
          chain: Chain.Ethereum,
          address: '0xfrom',
          decimals: 18,
          ticker: 'ETH',
        } as any,
        receiver: '0xto',
        amount: 1n,
      },
      overrideWalletCore as any
    )

    expect(mockGetWalletCore).not.toHaveBeenCalled()
    expect(mockBuildSendKeysignPayload.mock.calls[0][0].walletCore).toBe(overrideWalletCore)
  })

  it('rejects QBTC send when the vault holds only an ML-DSA-44 key', async () => {
    await expect(
      prepareSendTxFromKeys(
        { ...baseIdentity, publicKeyMldsa: mldsa44PublicKey },
        {
          coin: {
            chain: Chain.QBTC,
            address: 'qbtc-from',
            decimals: 8,
            ticker: 'QBTC',
          } as any,
          receiver: 'qbtc-to',
          amount: 100n,
        }
      )
    ).rejects.toThrow('expected a 1952-byte ML-DSA-65 public key in hex, got 1312 bytes')

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('rejects QBTC send when identity.publicKeyMldsa is missing', async () => {
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: {
          chain: Chain.QBTC,
          address: 'qbtc-from',
          decimals: 8,
          ticker: 'QBTC',
        } as any,
        receiver: 'qbtc-to',
        amount: 100n,
      })
    ).rejects.toThrow('Vault MLDSA public key required for QBTC send')

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('forwards chainPublicKeys to getPublicKey (seedphrase-imported vault)', async () => {
    const identity: VaultIdentity = {
      ...baseIdentity,
      chainPublicKeys: {
        [Chain.Ethereum]: '03per-chain-ecdsa',
      },
    }

    await prepareSendTxFromKeys(identity, {
      coin: {
        chain: Chain.Ethereum,
        address: '0xfrom',
        decimals: 18,
        ticker: 'ETH',
      } as any,
      receiver: '0xto',
      amount: 1_000_000_000_000_000_000n,
    })

    expect(mockGetPublicKey).toHaveBeenCalledWith(
      expect.objectContaining({
        chainPublicKeys: identity.chainPublicKeys,
      })
    )
  })

  it('forwards an XRP DestinationTag independently from memo', async () => {
    await prepareSendTxFromKeys(baseIdentity, {
      coin: {
        chain: Chain.Ripple,
        address: 'rFrom',
        decimals: 6,
        ticker: 'XRP',
        isNativeToken: true,
      } as any,
      receiver: 'rDestination',
      amount: 1_000_000n,
      destinationTag: 12345,
      memo: 'invoice 12345',
    })

    expect(mockBuildSendKeysignPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        receiver: 'rDestination',
        destinationTag: 12345,
        memo: 'invoice 12345',
      })
    )
  })

  it.each([undefined, 'TXLAQ63Xg1NAzckPwKHvzw7CSEmLMEqcdj'])(
    'rejects a Tron zero-address send before payload construction (token %s)',
    async id => {
      await expect(
        prepareSendTxFromKeys(baseIdentity, {
          coin: {
            chain: Chain.Tron,
            address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
            decimals: 6,
            ticker: id ? 'USDT' : 'TRX',
            id,
          },
          receiver: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
          amount: 1n,
        })
      ).rejects.toThrow(/Tron zero address.*unrecoverable/)
      expect(mockGetPublicKey).not.toHaveBeenCalled()
      expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
    }
  )

  it('allows a normal Tron recipient through to the payload builder', async () => {
    const receiver = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: { chain: Chain.Tron, address: receiver, decimals: 6, ticker: 'TRX' },
        receiver,
        amount: 1n,
      })
    ).resolves.toBe(mockPayload)
    expect(mockBuildSendKeysignPayload).toHaveBeenCalledWith(expect.objectContaining({ receiver }))
  })

  // -- Destination-guard tests (2urb + i9qum) --

  it('rejects the EVM zero address before building the payload', async () => {
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: { chain: Chain.Ethereum, address: '0xfrom', decimals: 18, ticker: 'ETH' } as any,
        receiver: '0x0000000000000000000000000000000000000000',
        amount: 1n,
      })
    ).rejects.toThrow(/Refusing to build transaction/)

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('rejects the EVM 0xdead burn address before building the payload', async () => {
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: { chain: Chain.Ethereum, address: '0xfrom', decimals: 18, ticker: 'ETH' } as any,
        receiver: '0x000000000000000000000000000000000000dEaD',
        amount: 1n,
      })
    ).rejects.toThrow(/Refusing to build transaction/)

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('rejects an EVM burn address on any EVM chain (shape-based, chain-agnostic)', async () => {
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: { chain: Chain.Base, address: '0xfrom', decimals: 18, ticker: 'ETH' } as any,
        receiver: '0xdead000000000000000042069420694206942069',
        amount: 1n,
      })
    ).rejects.toThrow(/Refusing to build transaction/)

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('rejects ERC-20 send where recipient equals the token contract address (own-token-contract burn)', async () => {
    const usdcContract = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: {
          chain: Chain.Ethereum,
          address: '0xfrom',
          decimals: 6,
          ticker: 'USDC',
          id: usdcContract,
        } as any,
        receiver: usdcContract,
        amount: 1_000_000n,
      })
    ).rejects.toThrow(/recipient.*is the token contract address/)

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('rejects own-token-contract regardless of address casing', async () => {
    const usdcContractLower = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const usdcContractChecksum = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: {
          chain: Chain.Ethereum,
          address: '0xfrom',
          decimals: 6,
          ticker: 'USDC',
          id: usdcContractLower,
        } as any,
        receiver: usdcContractChecksum,
        amount: 1_000_000n,
      })
    ).rejects.toThrow(/recipient.*is the token contract address/)

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })

  it('allows a normal EOA recipient for a native ETH send (guard must not block legit sends)', async () => {
    await prepareSendTxFromKeys(baseIdentity, {
      coin: { chain: Chain.Ethereum, address: '0xfrom', decimals: 18, ticker: 'ETH' } as any,
      receiver: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
      amount: 1_000_000_000_000_000n,
    })

    expect(mockBuildSendKeysignPayload).toHaveBeenCalledTimes(1)
  })

  // MAX is recorded from the caller, never re-derived downstream, so it only reaches
  // the payload if this layer passes it along.
  it('forwards the MAX flag to the payload builder', async () => {
    await prepareSendTxFromKeys(baseIdentity, {
      coin: { chain: Chain.Ton, address: 'UQfrom', decimals: 9, ticker: 'TON' } as any,
      receiver: 'UQto',
      amount: 9_950_000_000n,
      sendMaxAmount: true,
    })

    expect(mockBuildSendKeysignPayload).toHaveBeenCalledWith(expect.objectContaining({ sendMaxAmount: true }))
  })

  it('allows ERC-20 send to a different address (not the token contract)', async () => {
    const usdcContract = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const recipient = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
    await prepareSendTxFromKeys(baseIdentity, {
      coin: {
        chain: Chain.Ethereum,
        address: '0xfrom',
        decimals: 6,
        ticker: 'USDC',
        id: usdcContract,
      } as any,
      receiver: recipient,
      amount: 1_000_000n,
    })

    expect(mockBuildSendKeysignPayload).toHaveBeenCalledTimes(1)
  })

  it('rejects a USDC send whose recipient is a DIFFERENT known token contract (architecture#1774)', async () => {
    const usdcContract = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const usdtContract = '0xdac17f958d2ee523a2206206994597c13d831ec7'
    await expect(
      prepareSendTxFromKeys(baseIdentity, {
        coin: {
          chain: Chain.Ethereum,
          address: '0xfrom',
          decimals: 6,
          ticker: 'USDC',
          id: usdcContract,
        } as any,
        receiver: usdtContract,
        amount: 1_000_000n,
      })
    ).rejects.toThrow(/destination.*is the USDT token contract/)

    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })
})

// 2026-11-02 incident: a JS caller put the token contract under `contractAddress`; the unknown key was
// ignored and a 5 USDT send was prepared as a native BNB send.
describe('prepareSendTxFromKeys coin input validation', () => {
  const usdt = '0x55d398326f99059fF775485246999027B3197955'
  const nativeBnb = { chain: Chain.BSC, address: '0xfrom', decimals: 18, ticker: 'BNB' }
  const usdtCoin = { ...nativeBnb, ticker: 'USDT' }
  const receiver = '0x6fc4443666cEb0F55BCEBa84E1B68b5697309826'

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetWalletCore.mockResolvedValue(mockWalletCore)
    mockIsValidRecipient.mockReturnValue(true)
    mockGetPublicKey.mockReturnValue(mockPublicKey)
    mockBuildSendKeysignPayload.mockResolvedValue(mockPayload)
  })

  const send = (coin: unknown, to = receiver) =>
    prepareSendTxFromKeys(baseIdentity, { coin: coin as any, receiver: to, amount: 5_000_000_000_000_000_000n })
  const builtCoin = () => mockBuildSendKeysignPayload.mock.calls[0][0].coin

  it('treats contractAddress as the token id without mutating the input', async () => {
    const coin = Object.freeze({ ...usdtCoin, contractAddress: usdt })
    await send(coin)

    expect(builtCoin()).toEqual({ ...usdtCoin, id: usdt })
    expect(coin).toEqual({ ...usdtCoin, contractAddress: usdt })
  })

  it('accepts contractAddress equal to id', async () => {
    await send({ ...usdtCoin, id: usdt, contractAddress: usdt })

    expect(builtCoin()).toEqual({ ...usdtCoin, id: usdt })
  })

  it('copies a non-EVM contractAddress into id verbatim', async () => {
    const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    const solana = {
      chain: Chain.Solana,
      address: 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB',
      decimals: 6,
      ticker: 'USDC',
    }
    await send({ ...solana, contractAddress: mint }, 'BnJQssQwsYPcNb2RrW5SP1kVxijMqsA9VVQX1U1p4kkq')

    expect(builtCoin()).toEqual({ ...solana, id: mint })
  })

  it('passes a native coin through unchanged', async () => {
    const coin = Object.freeze({ ...nativeBnb })
    const before = structuredClone(coin)
    await send(coin)

    expect(builtCoin()).toEqual(before)
    expect(coin).toEqual(before)
  })

  it.each([
    ['a blank id', { ...nativeBnb, id: ' ' }],
    ['a blank contractAddress', { ...nativeBnb, contractAddress: '' }],
  ])('accepts %s as native', async (_, coin) => {
    await expect(send(coin)).resolves.toEqual(mockPayload)

    expect(builtCoin()).toEqual(nativeBnb)
    expect(builtCoin()).not.toHaveProperty('id')
  })

  it.each([
    ['a typo key', { ...usdtCoin, contract: usdt }, 'contract'],
    ['string decimals with the alias', { ...usdtCoin, decimals: '18', contractAddress: usdt }, 'decimals'],
    ['a SimpleCoinInput', { chain: Chain.BSC, token: usdt }, 'token'],
    ['an empty object', {}, 'chain'],
    ['an array', [], 'array'],
    ['an unknown chain', { ...nativeBnb, chain: 'bsc' }, 'chain'],
    ['a blank address', { ...nativeBnb, address: '  ' }, 'address'],
    ['the zero address as contractAddress', { ...nativeBnb, contractAddress: `0x${'0'.repeat(40)}` }, 'omit id'],
    ['the zero address as id', { ...nativeBnb, id: `0x${'0'.repeat(40)}` }, 'omit id'],
    ['contractAddress differing from id', { ...usdtCoin, id: usdt, contractAddress: '0xother' }, 'contractAddress'],
  ])('rejects %s', async (_, coin, key) => {
    await expect(send(coin)).rejects.toMatchObject({
      code: VaultErrorCode.InvalidConfig,
      message: expect.stringContaining(key),
    })
    expect(mockBuildSendKeysignPayload).not.toHaveBeenCalled()
  })
})
