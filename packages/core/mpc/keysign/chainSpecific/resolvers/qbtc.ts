import { create } from '@bufbuild/protobuf'
import { Chain } from '@vultisig/core-chain/Chain'
import { getQbtcSendFeeAmount, QBTC_SEND_FEE_FALLBACK } from '@vultisig/core-chain/chains/cosmos/gas'
import { getQbtcAccountInfo } from '@vultisig/core-chain/chains/cosmos/qbtc/getQbtcAccountInfo'
import { isFeeCoin } from '@vultisig/core-chain/coin/utils/isFeeCoin'
import {
  CosmosSpecificSchema,
  TransactionType,
} from '@vultisig/core-mpc/types/vultisig/keysign/v1/blockchain_specific_pb'

import { qbtcDefaultGasLimit } from '../../../chains/cosmos/qbtc/QBTCTx'
import { getKeysignCoin } from '../../utils/getKeysignCoin'
import { GetChainSpecificResolver } from '../resolver'

export const getQbtcChainSpecific: GetChainSpecificResolver<'cosmosSpecific'> = async ({
  keysignPayload,
  transactionType = TransactionType.UNSPECIFIED,
  timeoutTimestamp,
}) => {
  const coin = getKeysignCoin<typeof Chain.QBTC>(keysignPayload)
  const isNativeSend =
    transactionType === TransactionType.UNSPECIFIED && keysignPayload.signData?.case === undefined && isFeeCoin(coin)
  const gasLimit = isNativeSend ? qbtcDefaultGasLimit : undefined

  const [{ accountNumberBigInt, sequenceBigInt, latestBlock }, gas] = await Promise.all([
    getQbtcAccountInfo({ address: coin.address }),
    gasLimit ? getQbtcSendFeeAmount(gasLimit) : QBTC_SEND_FEE_FALLBACK,
  ])

  return create(CosmosSpecificSchema, {
    accountNumber: accountNumberBigInt,
    sequence: sequenceBigInt,
    transactionType,
    gas,
    gasLimit,
    ibcDenomTraces: {
      latestBlock: timeoutTimestamp ? `${latestBlock.split('_')[0]}_${timeoutTimestamp}` : latestBlock,
      baseDenom: '',
      path: '',
    },
  })
}
