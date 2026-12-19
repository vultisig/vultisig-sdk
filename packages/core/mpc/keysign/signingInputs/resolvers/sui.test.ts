import { Buffer } from 'buffer'

import { create } from '@bufbuild/protobuf'
import { Chain } from '@vultisig/core-chain/Chain'
import { buildSuiAddressBalanceTransfer } from '@vultisig/core-chain/chains/sui/addressBalanceTransfer'
import { getSuiTransactionDataDigest } from '@vultisig/core-chain/chains/sui/sign'
import { getCoinType } from '@vultisig/core-chain/coin/coinType'
import { shouldBePresent } from '@vultisig/lib-utils/assert/shouldBePresent'
import { initWasm, TW, type WalletCore } from '@trustwallet/wallet-core'
import type { PublicKey } from '@trustwallet/wallet-core/dist/src/wallet-core'
import { beforeAll, describe, expect, it } from 'vitest'

import { getSuiChainSpecific } from '../../chainSpecific/resolvers/sui'
import { SuiCoinSchema, SuiSpecificSchema } from '../../../types/vultisig/keysign/v1/blockchain_specific_pb'
import { CoinSchema } from '../../../types/vultisig/keysign/v1/coin_pb'
import { KeysignPayloadSchema } from '../../../types/vultisig/keysign/v1/keysign_message_pb'
import { SignSuiSchema } from '../../../types/vultisig/keysign/v1/wasm_execute_contract_payload_pb'
import { compileTx } from '../../../tx/compile/compileTx'
import { getPreSigningHashes } from '../../../tx/preSigningHashes'
import { getEncodedSigningInputs } from '../index'
import { getSuiSigningInputs } from './sui'

// Deterministic Ed25519 key for the round-trip checks.
const EDDSA_PRIVATE_KEY = new Uint8Array(32).fill(1)

// A real BCS-serialized Sui `TransactionData` (base64), built offline with
// `@mysten/sui` (split + transfer with explicit gas data). The signing path
// must treat these bytes as opaque: hash them under the transaction intent and
// sign, never reconstructing a Pay / PaySui input.
const UNSIGNED_TX_MSG =
  'AAACAAhkAAAAAAAAAAAgW4yMD3sdSyqcPk9QYXKDlKW2x9jp8KGyw9Tl9gcYKTACAgABAQAAAQEDAAAAAAEBAFuMjA97HUsqnD5PUGFyg5SltsfY6fChssPU5fYHGCkwARERERERERERERERERERERERERERERERERERERERERERAQAAAAAAAAAgBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwdbjIwPex1LKpw+T1BhcoOUpbbH2OnwobLD1OX2BxgpMOgDAAAAAAAAwMYtAAAAAAAA'

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')
const SUI_TYPE = '0x2::sui::SUI'
const TOKEN_TYPE = '0xabc::coin::USDC'

let walletCore: WalletCore
let publicKey: PublicKey
let signer: string

const buildSignSuiPayload = (unsignedTxMsg = UNSIGNED_TX_MSG) =>
  create(KeysignPayloadSchema, {
    coin: create(CoinSchema, {
      chain: Chain.Sui,
      ticker: 'SUI',
      address: signer,
      decimals: 9,
      isNativeToken: true,
      hexPublicKey: hex(publicKey.data()),
    }),
    signData: {
      case: 'signSui',
      value: create(SignSuiSchema, { unsignedTxMsg }),
    },
  })

const suiCoin = (id: string, balance: string, coinType = SUI_TYPE) =>
  create(SuiCoinSchema, {
    coinType,
    coinObjectId: id,
    version: '1',
    digest: `digest-${id}`,
    balance,
  })

beforeAll(async () => {
  walletCore = await initWasm()
  const privateKey = shouldBePresent(walletCore.PrivateKey.createWithData(EDDSA_PRIVATE_KEY))
  publicKey = privateKey.getPublicKeyEd25519()
  signer = walletCore.AnyAddress.createWithPublicKey(
    publicKey,
    getCoinType({ walletCore, chain: Chain.Sui })
  ).description()
})

describe('getSuiSigningInputs — signSui (pre-built PTB)', () => {
  it('forwards the PTB bytes verbatim via signDirectMessage', async () => {
    const [input] = await getSuiSigningInputs({
      keysignPayload: buildSignSuiPayload(),
      walletCore,
    })

    expect(input.signDirectMessage?.unsignedTxMsg).toBe(UNSIGNED_TX_MSG)
    expect(input.signer).toBe(signer)
    // It must not synthesize a native-send input.
    expect(input.pay).toBeFalsy()
    expect(input.paySui).toBeFalsy()
  })

  it('hashes to the transaction-intent digest (parity with the legacy path)', async () => {
    const [txInputData] = await getEncodedSigningInputs({
      keysignPayload: buildSignSuiPayload(),
      walletCore,
    })

    const hashes = getPreSigningHashes({
      walletCore,
      chain: Chain.Sui,
      txInputData,
    })

    const expected = getSuiTransactionDataDigest(new Uint8Array(Buffer.from(UNSIGNED_TX_MSG, 'base64')))

    expect(hashes).toHaveLength(1)
    expect(hex(hashes[0])).toBe(hex(expected))
  })

  it('compiles to a wallet-standard Ed25519 signature over the same bytes', async () => {
    const privateKey = shouldBePresent(walletCore.PrivateKey.createWithData(EDDSA_PRIVATE_KEY))
    const [txInputData] = await getEncodedSigningInputs({
      keysignPayload: buildSignSuiPayload(),
      walletCore,
    })

    const [digest] = getPreSigningHashes({
      walletCore,
      chain: Chain.Sui,
      txInputData,
    })

    // EdDSA 'raw' format uses canonical R || S byte order end to end.
    const rawSignature = shouldBePresent(privateKey.sign(digest, walletCore.Curve.ed25519))
    const signatures = {
      [hex(digest)]: {
        msg: '',
        r: hex(rawSignature.slice(0, 32)),
        s: hex(rawSignature.slice(32, 64)),
        der_signature: '',
      },
    }

    const compiled = compileTx({
      publicKey,
      txInputData,
      signatures,
      chain: Chain.Sui,
      walletCore,
    })

    const output = TW.Sui.Proto.SigningOutput.decode(compiled)
    expect(output.unsignedTx).toBe(UNSIGNED_TX_MSG)

    // Wallet Standard wire signature: flag(1) || sig(64) || pubKey(32).
    const serialized = new Uint8Array(Buffer.from(output.signature, 'base64'))
    expect(serialized).toHaveLength(97)
    expect(serialized[0]).toBe(0x00)
    expect(hex(serialized.slice(65))).toBe(hex(publicKey.data()))
    expect(publicKey.verify(serialized.slice(1, 65), digest)).toBe(true)
  })
})

describe('getSuiSigningInputs — native send', () => {
  it('rejects a memo (Sui has no native memo field)', async () => {
    const keysignPayload = create(KeysignPayloadSchema, {
      coin: create(CoinSchema, {
        chain: Chain.Sui,
        ticker: 'SUI',
        address: signer,
        decimals: 9,
        isNativeToken: true,
        hexPublicKey: hex(publicKey.data()),
      }),
      memo: 'deposit-12345',
    })

    expect(() => getSuiSigningInputs({ keysignPayload, walletCore })).toThrow('do not support a memo')
  })

  it('selects only the largest native objects needed to cover amount plus gas', async () => {
    const keysignPayload = create(KeysignPayloadSchema, {
      coin: create(CoinSchema, {
        chain: Chain.Sui,
        ticker: 'SUI',
        address: signer,
        decimals: 9,
        isNativeToken: true,
        hexPublicKey: hex(publicKey.data()),
      }),
      toAddress: signer,
      toAmount: '12',
      blockchainSpecific: {
        case: 'suicheSpecific',
        value: create(SuiSpecificSchema, {
          referenceGasPrice: '1000',
          gasBudget: '3',
          coins: [suiCoin('dust', '1'), suiCoin('covering', '20'), suiCoin('medium', '5')],
        }),
      },
    })

    const [input] = await getSuiSigningInputs({ keysignPayload, walletCore })

    expect(input.paySui).toBeDefined()
    expect(input.paySui?.inputCoins?.map(c => c.objectId)).toEqual(['covering'])
  })

  it('selects token inputs and a smallest-covering native gas object for token sends', async () => {
    const keysignPayload = create(KeysignPayloadSchema, {
      coin: create(CoinSchema, {
        chain: Chain.Sui,
        ticker: 'USDC',
        address: signer,
        decimals: 6,
        isNativeToken: false,
        contractAddress: TOKEN_TYPE,
        hexPublicKey: hex(publicKey.data()),
      }),
      toAddress: signer,
      toAmount: '10',
      blockchainSpecific: {
        case: 'suicheSpecific',
        value: create(SuiSpecificSchema, {
          referenceGasPrice: '1000',
          gasBudget: '20',
          coins: [
            suiCoin('gas-too-small', '10'),
            suiCoin('gas-large', '100'),
            suiCoin('gas-small-cover', '30'),
            suiCoin('token-small', '1', TOKEN_TYPE),
            suiCoin('token-cover', '10', TOKEN_TYPE),
          ],
        }),
      },
    })

    const [input] = await getSuiSigningInputs({ keysignPayload, walletCore })

    expect(input.pay).toBeDefined()
    expect(input.pay?.inputCoins?.map(c => c.objectId)).toEqual(['token-cover'])
    expect(input.pay?.gas?.objectId).toBe('gas-small-cover')
  })
})

describe('getSuiChainSpecific — signSui (pre-built PTB)', () => {
  it('reads gas back out of the PTB without touching the RPC', async () => {
    const chainSpecific = await getSuiChainSpecific({
      keysignPayload: buildSignSuiPayload(),
      walletCore,
    })

    // No coin selection: the PTB already names its own gas payment objects.
    expect(chainSpecific.coins).toHaveLength(0)
    // Gas is decoded from the bytes rather than left blank — a blank budget
    // makes `getSuiFeeAmount` report a 0 network fee on the confirmation
    // screen even though the chain charges the baked-in budget.
    expect(chainSpecific.gasBudget).toBe('3000000')
    expect(chainSpecific.referenceGasPrice).toBe('1000')
  })

  it('falls back to a blank SuiSpecific when the PTB cannot be decoded', async () => {
    const keysignPayload = create(KeysignPayloadSchema, {
      coin: create(CoinSchema, {
        chain: Chain.Sui,
        ticker: 'SUI',
        address: signer,
        decimals: 9,
        isNativeToken: true,
        hexPublicKey: hex(publicKey.data()),
      }),
      signData: {
        case: 'signSui',
        value: create(SignSuiSchema, { unsignedTxMsg: Buffer.from('not-a-ptb').toString('base64') }),
      },
    })

    const chainSpecific = await getSuiChainSpecific({ keysignPayload, walletCore })

    // Fee display is a presentation concern — it must never block a
    // transaction whose bytes are otherwise signable.
    expect(chainSpecific.gasBudget).toBe('')
    expect(chainSpecific.referenceGasPrice).toBe('')
  })
})

// The SIP-58 layouts pinned byte for byte in `addressBalanceTransfer.test.ts`,
// rebuilt here so the digest WalletCore signs is pinned too.
const addressBalanceNetwork = {
  sender: `0x${'0'.repeat(63)}a`,
  recipient: `0x${'0'.repeat(63)}1`,
  gasPrice: 100n,
  gasBudget: 3_000_000n,
  epoch: 1332n,
  chainIdentifier: '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S',
  nonce: 12345678,
}
const USDC_TYPE = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'
const layoutCoin = (id: number, balance: bigint, coinType = SUI_TYPE) => ({
  coinType,
  coinObjectId: `0x${id.toString(16).padStart(64, '0')}`,
  version: `${id}`,
  digest: '5PLj4rE6ZP1AXwT9CkyzX1zNvfSFVAKUB7T5uf5RCXvY',
  balance: balance.toString(),
})

describe('getSuiSigningInputs — SIP-58 address-balance layouts', () => {
  it.each([
    [
      'SUI from the address balance',
      {
        coinType: SUI_TYPE,
        amount: 1_000_000_000n,
        coinInputs: [],
        withdrawAmount: 1_000_000_000n,
        gasCoinAmount: 0n,
        gasPayment: [],
      },
      'a3413ced37d290efe20104851a3665a2ab11bd820535ca3ab3dd3139e30327cb',
    ],
    [
      'USDC from the address balance',
      {
        coinType: USDC_TYPE,
        amount: 1_000_000n,
        coinInputs: [],
        withdrawAmount: 1_000_000n,
        gasCoinAmount: 0n,
        gasPayment: [],
      },
      'edfb64b0b60acf0e0b520f7c3c88dbdf974e2f64391c8c6ecd5700fbccd443eb',
    ],
    [
      'SUI owned coin + address balance',
      {
        coinType: SUI_TYPE,
        amount: 1_000n,
        coinInputs: [layoutCoin(1, 400n)],
        withdrawAmount: 600n,
        gasCoinAmount: 0n,
        gasPayment: [],
      },
      '616a0e851e3446c5ce79a149900c98db705e1e02f41a35c0b2d3ee9181ca5f14',
    ],
    [
      'USDC owned coin + address balance',
      {
        coinType: USDC_TYPE,
        amount: 1_000_000n,
        coinInputs: [layoutCoin(2, 400_000n, USDC_TYPE)],
        withdrawAmount: 600_000n,
        gasCoinAmount: 0n,
        gasPayment: [],
      },
      'e7a067ea64f3d345b756ac41e1eed7bddd351e61431c24057f874ba477474657',
    ],
    [
      'SUI address balance topped up from the gas coin',
      {
        coinType: SUI_TYPE,
        amount: 1_000n,
        coinInputs: [],
        withdrawAmount: 200n,
        gasCoinAmount: 800n,
        gasPayment: [layoutCoin(7, 5_000_000n)],
      },
      'b66521895db20cc48f659de4ced26ba9f96e31ac45625574a43eb3a15ef2b8eb',
    ],
  ])('signs %s over the transaction-intent digest of its exact bytes', async (_, funding, digestHex) => {
    const bytes = await buildSuiAddressBalanceTransfer({ ...addressBalanceNetwork, ...funding })
    const [txInputData] = await getEncodedSigningInputs({
      keysignPayload: buildSignSuiPayload(Buffer.from(bytes).toString('base64')),
      walletCore,
    })

    const hashes = getPreSigningHashes({ walletCore, chain: Chain.Sui, txInputData })

    expect(hashes).toHaveLength(1)
    expect(hex(hashes[0])).toBe(hex(getSuiTransactionDataDigest(bytes)))
    expect(hex(hashes[0])).toBe(digestHex)
  })
})
