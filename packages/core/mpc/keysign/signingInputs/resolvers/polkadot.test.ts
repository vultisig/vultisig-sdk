import { Buffer } from 'buffer'

import { create } from '@bufbuild/protobuf'
import { initWasm, TW, type WalletCore } from '@trustwallet/wallet-core'
import { Chain } from '@vultisig/core-chain/Chain'
import { getCoinType } from '@vultisig/core-chain/coin/coinType'
import { PolkadotSpecificSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/blockchain_specific_pb'
import { CoinSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/coin_pb'
import { KeysignPayloadSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/keysign_message_pb'
import { shouldBePresent } from '@vultisig/lib-utils/assert/shouldBePresent'
import { beforeAll, describe, expect, it } from 'vitest'

import { compileTx } from '../../../tx/compile/compileTx'
import { getPreSigningHashes } from '../../../tx/preSigningHashes'
import { getEncodedSigningInputs } from '../index'
import { getPolkadotSigningInputs } from './polkadot'

// Polkadot Asset Hub genesis hash (statemint)
const GENESIS_HASH = '0x68d56f15f85d3136970ec16946040bc1752654e906147f7e43e9d539d7c3de2f'
// A real, checksum-valid SS58-0 Polkadot address (the //Alice account). Must be a
// genuinely valid destination now that resolvePolkadotToAddress throws on an invalid
// one instead of silently falling back to the sender (#966).
const TO_ADDRESS = '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5'
const FROM_ADDRESS = '14E5nqKAp3oAJcmzgs25fyAmgeNL66XceFLiTqAZkdVH5T38'
const BLOCK_HASH = '0xaabbccddeeff00112233445566778899aabbccddeeff00112233445566778899'
const EDDSA_PRIVATE_KEY = new Uint8Array(32).fill(1)
const CALL_INDICES_OFFSET = 107

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

const buildPayload = ({
  address = FROM_ADDRESS,
  hexPublicKey,
  allowDeath,
}: { address?: string; hexPublicKey?: string; allowDeath?: boolean } = {}) =>
  create(KeysignPayloadSchema, {
    coin: create(CoinSchema, {
      chain: Chain.Polkadot,
      ticker: 'DOT',
      address,
      decimals: 10,
      isNativeToken: true,
      ...(hexPublicKey ? { hexPublicKey } : {}),
    }),
    toAddress: TO_ADDRESS,
    toAmount: '10000000000',
    blockchainSpecific: {
      case: 'polkadotSpecific',
      value: create(PolkadotSpecificSchema, {
        recentBlockHash: BLOCK_HASH,
        nonce: 0n,
        currentBlockNumber: '20000000',
        specVersion: 1003004,
        transactionVersion: 26,
        genesisHash: GENESIS_HASH,
        ...(allowDeath === undefined ? {} : { allowDeath }),
      }),
    },
  })

describe('getPolkadotSigningInputs', () => {
  let walletCore: WalletCore

  beforeAll(async () => {
    walletCore = await initWasm()
  })

  it.each([false, true])('refuses a valid zero-account address before signing (allowDeath=%s)', async allowDeath => {
    const keysignPayload = buildPayload({ allowDeath })
    keysignPayload.toAddress = '111111111111111111111111111111111HC1'
    expect(walletCore.AnyAddress.isValid(keysignPayload.toAddress, walletCore.CoinType.polkadot)).toBe(true)
    await expect(async () => getPolkadotSigningInputs({ keysignPayload, walletCore })).rejects.toThrow(
      /Polkadot zero account/
    )
  })

  it('preserves legitimate self-sends', async () => {
    const keysignPayload = buildPayload({ address: TO_ADDRESS })
    const [input] = await getPolkadotSigningInputs({ keysignPayload, walletCore })
    expect(input.balanceCall?.assetTransfer?.toAddress).toBe(TO_ADDRESS)
  })

  it('uses methodIndex 3 (transfer_keep_alive) not 0 (transfer_allow_death)', async () => {
    const [input] = await getPolkadotSigningInputs({ keysignPayload: buildPayload(), walletCore })

    const callIndices = input.balanceCall?.assetTransfer?.callIndices?.custom
    expect(callIndices).toBeDefined()
    expect(callIndices?.methodIndex).toBe(3)
  })

  // The payload field is the only thing every co-signer can agree on, so it is
  // the only thing that may select the reaping call.
  it('uses methodIndex 0 (transfer_allow_death) only when the payload explicitly allows death', async () => {
    const [input] = await getPolkadotSigningInputs({ keysignPayload: buildPayload({ allowDeath: true }), walletCore })

    expect(input.balanceCall?.assetTransfer?.callIndices?.custom?.methodIndex).toBe(0)
  })

  it('keeps moduleIndex 10 (pallet_balances on Asset Hub)', async () => {
    const [input] = await getPolkadotSigningInputs({ keysignPayload: buildPayload(), walletCore })

    const callIndices = input.balanceCall?.assetTransfer?.callIndices?.custom
    expect(callIndices?.moduleIndex).toBe(10)
  })

  it.each([false, true])(
    'refuses an Asset Hub token payload instead of signing it as DOT (allowDeath=%s)',
    allowDeath => {
      const keysignPayload = buildPayload({ allowDeath })
      const coin = shouldBePresent(keysignPayload.coin)
      Object.assign(coin, { ticker: 'USDT', decimals: 6, contractAddress: '1984', isNativeToken: false })
      keysignPayload.toAmount = '1000000000'

      expect(() => getPolkadotSigningInputs({ keysignPayload, walletCore })).toThrow(/Polkadot token sends/)
    }
  )

  it.each([
    { label: 'non-native with empty contractAddress', isNativeToken: false, contractAddress: '' },
    { label: 'native flag set with non-empty contractAddress', isNativeToken: true, contractAddress: '1984' },
  ])('refuses a wire payload that is $label', ({ isNativeToken, contractAddress }) => {
    const keysignPayload = buildPayload()
    const coin = shouldBePresent(keysignPayload.coin)
    Object.assign(coin, { isNativeToken, contractAddress })

    expect(() => getPolkadotSigningInputs({ keysignPayload, walletCore })).toThrow(/Polkadot token sends/)
  })

  // #966 fund-safety: exercise the REAL isValidAddress (not the mocked resolver unit test) so a future
  // loosening of the production SS58 validator can't silently reintroduce a wrong-chain destination.
  it('rejects a wrong-network SS58 destination (Kusama prefix 2) via the production validator', async () => {
    // The //Alice account encoded for Kusama (prefix 2) — a valid SS58 checksum but the WRONG chain.
    const KUSAMA_ADDRESS = 'HNZata7iMYWmk5RvZRTiAsSDhV8366zq2YGb3tLH5Upf74F'
    const payload = create(KeysignPayloadSchema, {
      coin: create(CoinSchema, {
        chain: Chain.Polkadot,
        ticker: 'DOT',
        address: FROM_ADDRESS,
        decimals: 10,
        isNativeToken: true,
      }),
      toAddress: KUSAMA_ADDRESS,
      toAmount: '10000000000',
      blockchainSpecific: {
        case: 'polkadotSpecific',
        value: create(PolkadotSpecificSchema, {
          recentBlockHash: BLOCK_HASH,
          nonce: 0n,
          currentBlockNumber: '20000000',
          specVersion: 1003004,
          transactionVersion: 26,
          genesisHash: GENESIS_HASH,
        }),
      },
    })

    expect(() => getPolkadotSigningInputs({ keysignPayload: payload, walletCore })).toThrow(/refusing to fall back/)
  })

  it('pins the compiled SCALE call indices for transfer_keep_alive', async () => {
    const privateKey = shouldBePresent(walletCore.PrivateKey.createWithData(EDDSA_PRIVATE_KEY))
    const publicKey = privateKey.getPublicKeyEd25519()
    const address = walletCore.AnyAddress.createWithPublicKey(
      publicKey,
      getCoinType({ walletCore, chain: Chain.Polkadot })
    ).description()
    const keysignPayload = buildPayload({
      address,
      hexPublicKey: hex(publicKey.data()),
    })
    const [txInputData] = await getEncodedSigningInputs({
      keysignPayload,
      walletCore,
      publicKey,
    })
    const [hash] = getPreSigningHashes({
      walletCore,
      chain: Chain.Polkadot,
      txInputData,
    })
    const rawSignature = shouldBePresent(privateKey.sign(hash, walletCore.Curve.ed25519))
    const compiled = compileTx({
      publicKey,
      txInputData,
      signatures: {
        [hex(hash)]: {
          msg: '',
          r: hex(rawSignature.slice(0, 32)),
          s: hex(rawSignature.slice(32, 64)),
          der_signature: '',
        },
      },
      chain: Chain.Polkadot,
      walletCore,
    })

    const compiledOutput = TW.Polkadot.Proto.SigningOutput.decode(compiled)
    const encodedHex = hex(compiledOutput.encoded)

    expect(encodedHex.slice(CALL_INDICES_OFFSET * 2, (CALL_INDICES_OFFSET + 2) * 2)).toBe('0a03')
    const callIndexOffsets = [...encodedHex.matchAll(/0a03/g)]
      .map(({ index }) => index)
      .filter((index): index is number => index !== undefined)
      .map(index => index / 2)
    expect(callIndexOffsets).toEqual([CALL_INDICES_OFFSET])
  })
})

describe('Polkadot amount validation', () => {
  let walletCore: WalletCore
  beforeAll(async () => {
    walletCore = await initWasm()
  })

  it.each(['', ' ', '\t\n', '0x10', '+1', '-1', '-0', '1.5', '1e3'])('rejects malformed amount %j', async toAmount => {
    const keysignPayload = buildPayload()
    keysignPayload.toAmount = toAmount
    await expect(async () => getPolkadotSigningInputs({ keysignPayload, walletCore })).rejects.toThrow(/decimal/)
  })
})
