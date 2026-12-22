import { Buffer } from 'buffer'

import { isValidSuiAddress, normalizeSuiAddress } from '@mysten/sui/utils'
import { Chain } from '@vultisig/core-chain/Chain'
import { getSuiTransferDetails } from '@vultisig/core-chain/chains/sui/transactionReview/getTransferDetails'
import { parseSuiTx } from '@vultisig/core-chain/chains/sui/transactionReview/parser'
import { SuiTxData } from '@vultisig/core-chain/chains/sui/transactionReview/types'

import { KeysignPayload } from '../types/vultisig/keysign/v1/keysign_message_pb'

export type SuiKeysignReview = {
  transactionBytes: string
  data: SuiTxData
  requiresAcknowledgement: boolean
}

export const getSuiKeysignReview = (payload: KeysignPayload): SuiKeysignReview | { unreadable: true } | undefined => {
  const isSui = payload.coin?.chain === Chain.Sui
  const swap = isSui && payload.swapPayload?.case === 'swapkitSwapPayload' ? payload.swapPayload.value : undefined
  if (payload.signData.case !== 'signSui') {
    return swap ? { unreadable: true } : undefined
  }
  if (!isSui || !payload.coin) return { unreadable: true }

  const transactionBytes = payload.signData.value.unsignedTxMsg
  const data = parseSuiTx(transactionBytes)
  if (!data || !data.commands.length) return { unreadable: true }

  const signer = normalizeSuiAddress(payload.coin.address)
  if (!isValidSuiAddress(signer) || (data.sender !== signer && data.gasData.owner !== signer)) {
    return { unreadable: true }
  }
  // Other clients also receive the SwapKit wire bytes. Both representations
  // must agree with the transaction sent to the Sui signer.
  if (swap && Buffer.from(swap.txPayload).toString('base64') !== transactionBytes) {
    return { unreadable: true }
  }

  // Move calls can have independent effects on any accessible objects.
  // Non-native coin amounts and unresolved transfers likewise need review.
  const requiresAcknowledgement =
    data.inputs.some(input => input.kind === 'fundsWithdrawal') ||
    data.commands.some((command, commandIndex) => {
      if (command.kind === 'SplitCoins' || command.kind === 'MergeCoins') return false
      if (command.kind !== 'TransferObjects') return true
      const transfer = getSuiTransferDetails({ data, commandIndex })
      return !transfer?.recipient || transfer.splitAmount === undefined || !transfer.nativeCoin
    })

  return { transactionBytes, data, requiresAcknowledgement }
}

export const assertSuiKeysignReview = (payload: KeysignPayload) => {
  const review = getSuiKeysignReview(payload)
  if (review && 'unreadable' in review) throw new Error('Unable to review the Sui transaction')
}
