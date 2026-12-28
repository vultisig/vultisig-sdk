import { create } from '@bufbuild/protobuf'
import { initWasm, WalletCore } from '@trustwallet/wallet-core'
import { beforeAll, describe, expect, it } from 'vitest'

import { EthereumSpecificSchema } from '../../../../types/vultisig/keysign/v1/blockchain_specific_pb'
import { CoinSchema } from '../../../../types/vultisig/keysign/v1/coin_pb'
import { KeysignPayloadSchema } from '../../../../types/vultisig/keysign/v1/keysign_message_pb'
import { getEvmSigningInputs } from './index'

const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
const PAYEE = '0x1111111111111111111111111111111111111111'

const makePayload = ({ toAddress, isNativeToken }: { toAddress: string; isNativeToken: boolean }) =>
  create(KeysignPayloadSchema, {
    coin: create(CoinSchema, {
      chain: 'Ethereum',
      ticker: isNativeToken ? 'ETH' : 'USDC',
      address: '0x2222222222222222222222222222222222222222',
      decimals: isNativeToken ? 18 : 6,
      isNativeToken,
      contractAddress: isNativeToken ? '' : USDC,
    }),
    toAddress,
    toAmount: '1000000',
    blockchainSpecific: {
      case: 'ethereumSpecific',
      value: create(EthereumSpecificSchema, {
        maxFeePerGasWei: '20000000000',
        priorityFee: '1000000000',
        nonce: 1n,
        gasLimit: '65000',
      }),
    },
  })

describe('getEvmSigningInputs ERC-20 self-transfer guard', () => {
  let walletCore: WalletCore
  beforeAll(async () => {
    walletCore = await initWasm()
  })

  it.each([
    { label: 'exact-case token contract', toAddress: USDC, isNativeToken: false, throws: true },
    { label: 'lowercase token contract', toAddress: USDC.toLowerCase(), isNativeToken: false, throws: true },
    { label: 'uppercase 0X prefix token contract', toAddress: USDC.toUpperCase(), isNativeToken: false, throws: true },
    { label: 'normal payee', toAddress: PAYEE, isNativeToken: false, throws: false },
    { label: 'native ETH transfer', toAddress: USDC, isNativeToken: true, throws: false },
  ])('$label', async ({ toAddress, isNativeToken, throws }) => {
    const call = getEvmSigningInputs({ keysignPayload: makePayload({ toAddress, isNativeToken }), walletCore })
    if (throws) await expect(call).rejects.toThrow(/token contract itself/)
    else await expect(call).resolves.toHaveLength(1)
  })
})
