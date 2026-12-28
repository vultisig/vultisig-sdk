import { solanaConfig } from '@vultisig/core-chain/chains/solana/solanaConfig'
import { KeysignPayload } from '@vultisig/core-mpc/types/vultisig/keysign/v1/keysign_message_pb'
import { shouldBePresent } from '@vultisig/lib-utils/assert/shouldBePresent'
import { assertBoundedInt } from '@vultisig/lib-utils/bigint/assertBoundedInt'
import { parseNonNegativeBigInt } from '@vultisig/lib-utils/bigint/parseNonNegativeBigInt'
import { maxBigInt } from '@vultisig/lib-utils/math/maxBigInt'
import { TW, WalletCore } from '@trustwallet/wallet-core'
import Long from 'long'

import { getBlockchainSpecificValue } from '../../../chainSpecific/KeysignChainSpecific'
import { getKeysignCoin } from '../../../utils/getKeysignCoin'

type GetSolanaSendSigningInputInput = {
  keysignPayload: KeysignPayload
  walletCore: WalletCore
}

export const getSolanaSendSigningInput = ({
  keysignPayload,
  walletCore,
}: GetSolanaSendSigningInputInput): TW.Solana.Proto.SigningInput => {
  const coin = getKeysignCoin(keysignPayload)

  const {
    recentBlockHash,
    fromTokenAssociatedAddress,
    toTokenAssociatedAddress,
    programId,
    computeLimit,
    priorityFee,
  } = getBlockchainSpecificValue(keysignPayload.blockchainSpecific, 'solanaSpecific')

  // sdk#1200: bound before BigInt() rather than letting an out-of-range
  // magnitude flow through unchecked into the uint64 priorityFeePrice proto
  // field below (Long.fromString two's-complement-wraps out-of-range values).
  // Floor at the config minimum so co-signers all encode the same
  // `setComputeUnitPrice` instruction when the wire value is missing.
  const priorityFeePrice = maxBigInt(
    priorityFee ? BigInt(assertBoundedInt(priorityFee, 'uint64')) : 0n,
    BigInt(solanaConfig.priorityFeePrice)
  )
  if (priorityFeePrice > BigInt(solanaConfig.maxPriorityFeePrice)) {
    throw new Error(`Solana priority fee price ${priorityFeePrice} exceeds maximum ${solanaConfig.maxPriorityFeePrice}`)
  }

  const parsedComputeLimit = computeLimit ? parseNonNegativeBigInt(computeLimit) : BigInt(solanaConfig.priorityFeeLimit)
  if (parsedComputeLimit > BigInt(solanaConfig.maxPriorityFeeLimit)) {
    throw new Error(
      `Solana compute unit limit ${parsedComputeLimit} exceeds maximum ${solanaConfig.maxPriorityFeeLimit}`
    )
  }
  const priorityFeeLimit = Number(parsedComputeLimit)

  const amount = assertBoundedInt(parseNonNegativeBigInt(keysignPayload.toAmount).toString(), 'uint64')
  const sender = coin.address
  const recipient = keysignPayload.toAddress

  const getSigningInputCoinSpecificFields = (): Partial<TW.Solana.Proto.SigningInput> => {
    if (!coin.id) {
      return {
        transferTransaction: TW.Solana.Proto.Transfer.create({
          recipient,
          value: Long.fromString(amount, true),
          memo: keysignPayload.memo,
        }),
      }
    }

    const tokenProgramId = programId
      ? TW.Solana.Proto.TokenProgramId.Token2022Program
      : TW.Solana.Proto.TokenProgramId.TokenProgram

    const tokenTransferSharedFields = {
      tokenMintAddress: coin.id,
      senderTokenAddress: fromTokenAssociatedAddress,
      amount: Long.fromString(amount, true),
      decimals: coin.decimals,
      tokenProgramId,
      memo: keysignPayload.memo,
    }

    if (!toTokenAssociatedAddress) {
      const receiverSolanaAddress = shouldBePresent(
        walletCore.SolanaAddress.createWithString(recipient),
        'receiver Solana address'
      )

      const recipientTokenAddress = programId
        ? receiverSolanaAddress.token2022Address(coin.id)
        : receiverSolanaAddress.defaultTokenAddress(coin.id)

      const tokenTransferMessage = TW.Solana.Proto.CreateAndTransferToken.create({
        ...tokenTransferSharedFields,
        recipientMainAddress: recipient,
        recipientTokenAddress,
      })

      return {
        createAndTransferTokenTransaction: tokenTransferMessage,
      }
    }

    return {
      tokenTransferTransaction: TW.Solana.Proto.TokenTransfer.create({
        ...tokenTransferSharedFields,
        recipientTokenAddress: toTokenAssociatedAddress,
      }),
    }
  }

  const signingInput = TW.Solana.Proto.SigningInput.create({
    v0Msg: true,
    recentBlockhash: recentBlockHash,
    sender,
    priorityFeePrice: TW.Solana.Proto.PriorityFeePrice.create({
      price: Long.fromString(priorityFeePrice.toString()),
    }),
    priorityFeeLimit: TW.Solana.Proto.PriorityFeeLimit.create({
      limit: priorityFeeLimit,
    }),
    ...getSigningInputCoinSpecificFields(),
  })

  return signingInput
}
