import { Buffer } from 'buffer'
import { create } from '@bufbuild/protobuf'
import { Chain } from '@vultisig/core-chain/Chain'
import { isChainOfKind } from '@vultisig/core-chain/ChainKind'
import { normalizeRippleDestination } from '@vultisig/core-chain/chains/ripple/address'
import { getSignableIssuedCurrencyAmount, parseRippleTokenId } from '@vultisig/core-chain/chains/ripple/issuedCurrency'
import { validateTonComment } from '@vultisig/core-chain/chains/ton/comment'
import { assertSafeDestination } from '@vultisig/core-chain/security/dangerousAddresses'
import { AccountCoin } from '@vultisig/core-chain/coin/AccountCoin'
import { getCoinBalance } from '@vultisig/core-chain/coin/balance'
import { attempt } from '@vultisig/lib-utils/attempt'
import { isFeeCoin } from '@vultisig/core-chain/coin/utils/isFeeCoin'
import { getChainSpecific } from '@vultisig/core-mpc/keysign/chainSpecific'
import { FeeSettings } from '@vultisig/core-mpc/keysign/chainSpecific/FeeSettings'
import { refineKeysignAmount } from '@vultisig/core-mpc/keysign/refine/amount'
import { refineKeysignUtxo } from '@vultisig/core-mpc/keysign/refine/utxo'
import { getKeysignUtxoInfo } from '@vultisig/core-mpc/keysign/utxo/getKeysignUtxoInfo'
import { KeysignLibType } from '@vultisig/core-mpc/mpcLib'
import { toCommCoin } from '@vultisig/core-mpc/types/utils/commCoin'
import { TransactionType } from '@vultisig/core-mpc/types/vultisig/keysign/v1/blockchain_specific_pb'
import { KeysignPayload, KeysignPayloadSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/keysign_message_pb'
import { WalletCore } from '@trustwallet/wallet-core'
import { PublicKey } from '@trustwallet/wallet-core/dist/src/wallet-core'

import { getBlockchainSpecificValue } from '../chainSpecific/KeysignChainSpecific'
import { BuildKeysignPayloadError } from '../error'
import { isSameSuiCoinType, suiNativeCoinType } from '../suiCoinSelection'
import { getKeysignAmount } from '../utils/getKeysignAmount'
import { validateDestinationTag } from '../utils/rippleDestinationTag'
import { assertBittensorDestinationStaysAlive } from './assertBittensorDestinationStaysAlive'
import { getCosmosWasmTokenTransferPayload } from './cosmosWasm'
import { getSuiAddressBalanceSendSignData } from './suiAddressBalance'

export type BuildSendKeysignPayloadInput = {
  coin: AccountCoin
  receiver: string
  amount: bigint
  memo?: string
  /** XRPL DestinationTag, kept independent from the free-text memo. */
  destinationTag?: number
  vaultId: string
  localPartyId: string
  publicKey: PublicKey | null
  /** When `publicKey` is null (e.g. MLDSA-only chain), supply raw hex for `coin.hexPublicKey`. */
  hexPublicKeyOverride?: string
  libType: KeysignLibType
  walletCore: WalletCore
  feeSettings?: FeeSettings
  /**
   * Whether the caller's UI offered this as a MAX send. UTXO signers use it to
   * sweep the selected inputs; other chain families either record it as
   * descriptive metadata or sign the explicit `amount` unchanged.
   */
  sendMaxAmount?: boolean
  /**
   * TON only: pay the network fee in the jetton being sent through the gasless
   * relay instead of holding TON. Needs a W5 account and a jetton the relay
   * accepts; `getFeeAmount` then returns the commission in that jetton's units.
   */
  tonGasless?: boolean
  /**
   * Empty the account with a Substrate `transfer_allow_death` (Polkadot,
   * Bittensor): the chain reaps the sender once its balance drops below the
   * existential deposit, and the amount is no longer clamped to keep it. Only
   * for an explicit user choice, with the reap disclosed; ignored elsewhere.
   */
  allowDeath?: boolean
}

type AssertTonMemoFitsInput = {
  coin: AccountCoin
  keysignPayload: KeysignPayload
}

/**
 * Rejects a TON memo that will not fit the cell it is destined for, while the
 * payload is still being built.
 *
 * Without this the only check is in the signing-input resolver, which runs
 * after the user has reviewed and approved the transaction — an oversized
 * jetton memo surfaces there as a bare WalletCore "Internal error". Deferred to
 * the end of the build because the jetton cap depends on the final signed
 * amount and on `isActiveDestination`, which `getChainSpecific` resolves.
 *
 * Raised as a [BuildKeysignPayloadError] because it is bad input, not a
 * transient failure: callers stop retrying and show it.
 */
const assertTonMemoFits = ({ coin, keysignPayload }: AssertTonMemoFitsInput): void => {
  const { memo } = keysignPayload
  if (coin.chain !== Chain.Ton || !memo) {
    return
  }

  const { isActiveDestination } = getBlockchainSpecificValue(keysignPayload.blockchainSpecific, 'tonSpecific')

  try {
    validateTonComment({
      memo,
      jetton: isFeeCoin(coin) ? undefined : { amount: getKeysignAmount(keysignPayload), isActiveDestination },
    })
  } catch (error) {
    // Re-raised as a domain error so callers stop retrying and show it; the
    // validator's message already names the real cap and the actual length.
    throw new BuildKeysignPayloadError('ton-memo-too-long', error instanceof Error ? error.message : String(error))
  }
}

type GetSendSignDataInput = {
  coin: AccountCoin
  keysignPayload: KeysignPayload
  sendMaxAmount?: boolean
  skipCoinOnlyCheck?: boolean
}

/**
 * Applies pre-built `signData` for a Sui transfer that only SIP-58 address
 * balances can fund, updating `toAmount` when `sendMaxAmount` reserves gas.
 */
const applySendSignData = async ({
  coin,
  keysignPayload,
  sendMaxAmount,
  skipCoinOnlyCheck,
}: GetSendSignDataInput): Promise<boolean> => {
  if (coin.chain !== Chain.Sui) return false

  const resolved = await getSuiAddressBalanceSendSignData(keysignPayload, {
    sendMaxAmount,
    skipCoinOnlyCheck,
  })
  if (!resolved) return false

  keysignPayload.signData = resolved.signData
  keysignPayload.toAmount = resolved.amount.toString()
  return true
}

type AssertPrebuiltAmountKeptInput = {
  keysignPayload: KeysignPayload
  builtAmount: string
}

/**
 * Rejects an amount refinement that a pre-built Sui PTB does not carry: the
 * bytes already encode the amount, so clamping only `toAmount` would sign one
 * amount and show another.
 */
const assertPrebuiltAmountKept = ({ keysignPayload, builtAmount }: AssertPrebuiltAmountKeptInput): void => {
  if (keysignPayload.signData.case === 'signSui' && keysignPayload.toAmount !== builtAmount) {
    throw new BuildKeysignPayloadError('not-enough-funds')
  }
}

export const buildSendKeysignPayload = async ({
  coin,
  receiver,
  amount,
  memo,
  destinationTag,
  vaultId,
  localPartyId,
  publicKey,
  hexPublicKeyOverride,
  walletCore,
  libType,
  feeSettings,
  sendMaxAmount,
  tonGasless,
  allowDeath,
}: BuildSendKeysignPayloadInput) => {
  const hexPublicKey = hexPublicKeyOverride ?? (publicKey ? Buffer.from(publicKey.data()).toString('hex') : undefined)
  if (!hexPublicKey) {
    throw new Error('buildSendKeysignPayload requires publicKey or hexPublicKeyOverride')
  }

  const rippleDestination = coin.chain === Chain.Ripple ? normalizeRippleDestination(receiver) : undefined
  const normalizedReceiver = rippleDestination?.address ?? receiver
  const embeddedDestinationTag = rippleDestination?.destinationTag
  if (
    embeddedDestinationTag !== undefined &&
    destinationTag !== undefined &&
    embeddedDestinationTag !== destinationTag
  ) {
    throw new BuildKeysignPayloadError(
      'ripple-destination-tag-invalid',
      `Conflicting XRP destination tags: X-address ${embeddedDestinationTag}, field ${destinationTag}`
    )
  }
  const effectiveDestinationTag = destinationTag ?? embeddedDestinationTag
  if (effectiveDestinationTag !== undefined) validateDestinationTag(effectiveDestinationTag)

  // Fund-safety: refuse known burn / program destinations here, on the path
  // every wallet send goes through, not only in the SDK's agent prep helpers.
  // Runs on the normalized receiver so an XRP X-address wrapping a black-hole
  // account is caught too. Raised as a [BuildKeysignPayloadError] because it
  // is bad input, not a transient failure: callers stop retrying and show it.
  try {
    assertSafeDestination(coin.chain, normalizedReceiver)
  } catch (error) {
    throw new BuildKeysignPayloadError('dangerous-destination', error instanceof Error ? error.message : String(error))
  }

  // Reject an amount the ledger cannot carry exactly while the payload is still
  // being built, so the user sees why instead of a WalletCore error after
  // review. Raised as a [BuildKeysignPayloadError] because it is bad input, not
  // a transient failure: callers stop retrying and show it.
  if (coin.chain === Chain.Ripple && coin.id) {
    const tokenId = coin.id
    const signable = attempt(() => {
      if (amount <= 0n) {
        throw new Error('XRP issued-currency Payment amount must be positive')
      }

      return getSignableIssuedCurrencyAmount({
        ...parseRippleTokenId(tokenId),
        amount,
        decimals: coin.decimals,
      })
    })

    if ('error' in signable) {
      throw new BuildKeysignPayloadError(
        'ripple-issued-currency-amount-invalid',
        signable.error instanceof Error ? signable.error.message : String(signable.error)
      )
    }
  }

  const cosmosWasmTokenTransferPayload = getCosmosWasmTokenTransferPayload({
    coin,
    receiver: normalizedReceiver,
    amount,
  })

  // Keep tag-only XRP sends compatible with legacy signers that do not read
  // RippleSpecific.destinationTag yet. An explicit memo remains independent
  // when it differs from the tag; an equal memo is treated as the compatibility
  // carrier by the signing-input resolver.
  const keysignMemo = memo || (coin.chain === Chain.Ripple ? effectiveDestinationTag?.toString() : undefined)

  let keysignPayload = create(KeysignPayloadSchema, {
    coin: toCommCoin({
      ...coin,
      hexPublicKey,
    }),
    toAddress: normalizedReceiver,
    toAmount: amount.toString(),
    memo: keysignMemo,
    vaultLocalPartyId: localPartyId,
    vaultPublicKeyEcdsa: vaultId,
    libType,
    utxoInfo: await getKeysignUtxoInfo(coin),
    contractPayload: cosmosWasmTokenTransferPayload
      ? {
          case: 'wasmExecuteContractPayload',
          value: cosmosWasmTokenTransferPayload,
        }
      : undefined,
  })

  await applySendSignData({ coin, keysignPayload, sendMaxAmount })

  const resolveChainSpecific = () =>
    cosmosWasmTokenTransferPayload
      ? getChainSpecific({
          keysignPayload,
          walletCore,
          transactionType: TransactionType.GENERIC_CONTRACT,
          destinationTag: effectiveDestinationTag,
          sendMaxAmount,
          allowDeath,
        })
      : getChainSpecific({
          keysignPayload,
          feeSettings,
          walletCore,
          destinationTag: effectiveDestinationTag,
          sendMaxAmount,
          allowDeath,
          ...(coin.chain === Chain.Ripple ? { transactionType: TransactionType.RIPPLE_PAYMENT } : {}),
          ...(coin.chain === Chain.Ton && tonGasless ? { gasless: true } : {}),
        })

  try {
    keysignPayload.blockchainSpecific = await resolveChainSpecific()
    // For a Sui token send, legacy coin selection does not throw if refined gas
    // outgrew every owned SUI gas coin; check coverage here and retry SIP-58.
    if (
      coin.chain === Chain.Sui &&
      keysignPayload.signData.case !== 'signSui' &&
      coin.id &&
      !isSameSuiCoinType(coin.id, suiNativeCoinType) &&
      keysignPayload.blockchainSpecific.case === 'suicheSpecific'
    ) {
      const { coins, gasBudget } = keysignPayload.blockchainSpecific.value
      const refinedBudget = gasBudget ? BigInt(gasBudget) : 0n
      const hasCoveringSuiGasCoin = coins.some(
        c => isSameSuiCoinType(c.coinType, suiNativeCoinType) && BigInt(c.balance) >= refinedBudget
      )
      if (
        refinedBudget > 0n &&
        !hasCoveringSuiGasCoin &&
        (await applySendSignData({
          coin,
          keysignPayload,
          sendMaxAmount,
          skipCoinOnlyCheck: true,
        }))
      ) {
        keysignPayload.blockchainSpecific = await resolveChainSpecific()
      }
    }
  } catch (error) {
    // If legacy Sui gas refinement raised the budget above owned coin coverage,
    // retry through SIP-58 address-balance funding before failing.
    if (
      coin.chain === Chain.Sui &&
      keysignPayload.signData.case !== 'signSui' &&
      error instanceof Error &&
      /Insufficient Sui coin balance|Insufficient SUI balance|No single Sui gas coin/i.test(error.message) &&
      (await applySendSignData({
        coin,
        keysignPayload,
        sendMaxAmount,
        skipCoinOnlyCheck: true,
      }))
    ) {
      keysignPayload.blockchainSpecific = await resolveChainSpecific()
    } else {
      throw error
    }
  }

  const balance = await getCoinBalance(coin)

  // Refinement reads the payload (balance, fee, UTXOs), never the WalletCore
  // key, so it runs on the `hexPublicKeyOverride` path too (#1390). Skipping it
  // there left a MAX send signing a stale `balance - fee` the chain rejects.
  const builtAmount = keysignPayload.toAmount
  keysignPayload = await refineKeysignAmount({
    keysignPayload,
    walletCore,
    balance,
  })

  assertPrebuiltAmountKept({ keysignPayload, builtAmount })

  if (isChainOfKind(coin.chain, 'utxo')) {
    keysignPayload = await refineKeysignUtxo({
      keysignPayload,
      walletCore,
    })
  }

  assertTonMemoFits({ coin, keysignPayload })
  await assertBittensorDestinationStaysAlive({ coin, keysignPayload })

  return keysignPayload
}
