import { Buffer } from 'buffer'
import { getCoinType } from '@vultisig/core-chain/coin/coinType'
import { shouldBePresent } from '@vultisig/lib-utils/assert/shouldBePresent'
import { bigIntToHex } from '@vultisig/lib-utils/bigint/bigIntToHex'
import { stripHexPrefix } from '@vultisig/lib-utils/hex/stripHexPrefix'
import { parseNonNegativeBigInt } from '@vultisig/lib-utils/bigint/parseNonNegativeBigInt'
import { TW } from '@trustwallet/wallet-core'
import Long from 'long'

import { getBlockchainSpecificValue } from '../../chainSpecific/KeysignChainSpecific'
import { getKeysignChain } from '../../utils/getKeysignChain'
import { resolvePolkadotToAddress } from '../../utils/resolvePolkadotToAddress'
import { SigningInputsResolver } from '../resolver'

export const getPolkadotSigningInputs: SigningInputsResolver<'polkadot'> = ({ keysignPayload, walletCore }) => {
  const coin = shouldBePresent(keysignPayload.coin)
  if (!coin.isNativeToken || coin.contractAddress !== '') {
    throw new Error(
      `Polkadot token sends are not supported yet: refusing to sign ${coin.ticker} as a native DOT transfer`
    )
  }

  const chain = getKeysignChain(keysignPayload)
  const toAddress = resolvePolkadotToAddress({
    keysignPayload,
    walletCore,
  })

  const { recentBlockHash, nonce, currentBlockNumber, specVersion, transactionVersion, genesisHash, allowDeath } =
    getBlockchainSpecificValue(keysignPayload.blockchainSpecific, 'polkadotSpecific')

  // Amount: converted to hexadecimal, stripped of '0x'
  const amountHex = Buffer.from(stripHexPrefix(bigIntToHex(parseNonNegativeBigInt(keysignPayload.toAmount))), 'hex')

  // methodIndex 3 = transfer_keep_alive on Asset Hub (statemint pallet_balances).
  // method 0 = transfer_allow_death, which reaps the sender's account when the
  // remaining balance drops below ED (0.01 DOT) — only when the payload says the
  // user explicitly chose to empty the account. app + mcp-ts already use method 3;
  // this aligns the SDK keysign path with them.
  const callIndices = TW.Polkadot.Proto.CallIndices.create({
    custom: TW.Polkadot.Proto.CustomCallIndices.create({
      moduleIndex: 10,
      methodIndex: allowDeath ? 0 : 3,
    }),
  })

  const assetTransfer = TW.Polkadot.Proto.Balance.AssetTransfer.create({
    callIndices,
    toAddress,
    value: new Uint8Array(amountHex),
    assetId: 0,
    feeAssetId: 0,
  })

  const balance = TW.Polkadot.Proto.Balance.create({
    assetTransfer,
  })

  const nonceLong = nonce == BigInt(0) ? Long.ZERO : Long.fromString(nonce.toString())
  const currentBlockNumberLong = Long.fromString(currentBlockNumber)
  const periodLong = Long.fromString('64')

  const era = TW.Polkadot.Proto.Era.create({
    blockNumber: currentBlockNumberLong,
    period: periodLong,
  })

  const coinType = getCoinType({
    walletCore,
    chain,
  })

  const hexToBytes = (hex: string): Uint8Array => new Uint8Array(Buffer.from(stripHexPrefix(hex), 'hex'))

  const ss58Prefix = walletCore.CoinTypeExt.ss58Prefix(coinType)
  const input = TW.Polkadot.Proto.SigningInput.create({
    genesisHash: hexToBytes(genesisHash),
    blockHash: hexToBytes(recentBlockHash),
    nonce: nonceLong,
    specVersion: specVersion,
    transactionVersion: transactionVersion,
    network: ss58Prefix,
    era: era,
    balanceCall: balance,
  })

  return [input]
}
