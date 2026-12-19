import { create } from '@bufbuild/protobuf'
import { toBase64 } from '@mysten/sui/utils'
import { randomBytes } from '@noble/hashes/utils.js'
import {
  buildSuiAddressBalanceTransfer,
  SuiAddressBalanceFunding,
} from '@vultisig/core-chain/chains/sui/addressBalanceTransfer'
import { getSuiClient } from '@vultisig/core-chain/chains/sui/client'
import { suiGasBudget, suiMinGasBudget } from '@vultisig/core-chain/chains/sui/config'
import { listAllSuiCoins, SuiCoinObject } from '@vultisig/core-chain/chains/sui/listAllCoins'
import {
  describeSuiExecutionFailure,
  getSuiResultTransaction,
  isSuiExecutionSuccess,
  SuiTransactionResultLike,
} from '@vultisig/core-chain/chains/sui/transactionResult'
import { attempt } from '@vultisig/lib-utils/attempt'
import { shouldBePresent } from '@vultisig/lib-utils/assert/shouldBePresent'
import { maxBigInt } from '@vultisig/lib-utils/math/maxBigInt'
import { minBigInt } from '@vultisig/lib-utils/math/minBigInt'

import { KeysignPayload } from '@vultisig/core-mpc/types/vultisig/keysign/v1/keysign_message_pb'
import { SignSuiSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/wasm_execute_contract_payload_pb'
import { getSuiSimulatedGasBudget } from '../chainSpecific/resolvers/sui/refine'
import { BuildKeysignPayloadError } from '../error'
import { getSuiCoinBalance, isSameSuiCoinType, maxSuiInputCoinObjects, suiNativeCoinType } from '../suiCoinSelection'
import { getKeysignCoin } from '../utils/getKeysignCoin'

const sumBalances = (coins: readonly SuiCoinObject[]): bigint =>
  coins.reduce((total, coin) => total + getSuiCoinBalance(coin), 0n)

const byBalanceDescending = (lhs: SuiCoinObject, rhs: SuiCoinObject): number => {
  const lhsBalance = getSuiCoinBalance(lhs)
  const rhsBalance = getSuiCoinBalance(rhs)
  if (lhsBalance !== rhsBalance) return lhsBalance > rhsBalance ? -1 : 1
  return lhs.coinObjectId.localeCompare(rhs.coinObjectId)
}

/** Largest non-zero coins first until `target` is reached or the object cap is hit; may fall short. */
const takeSuiCoins = (coins: readonly SuiCoinObject[], target: bigint): SuiCoinObject[] => {
  const sorted = coins.filter(coin => getSuiCoinBalance(coin) > 0n).sort(byBalanceDescending)

  const taken: SuiCoinObject[] = []
  let total = 0n
  for (const coin of sorted) {
    if (total >= target || taken.length >= maxSuiInputCoinObjects) break
    taken.push(coin)
    total += getSuiCoinBalance(coin)
  }
  return taken
}

const coversWithCoins = (coins: readonly SuiCoinObject[], target: bigint): boolean =>
  sumBalances(takeSuiCoins(coins, target)) >= target

/** The smallest SUI coin that covers the whole gas budget on its own. */
const findSuiGasCoin = (suiCoins: readonly SuiCoinObject[], gasBudget: bigint): SuiCoinObject | undefined =>
  suiCoins
    .filter(coin => getSuiCoinBalance(coin) >= gasBudget)
    .sort(byBalanceDescending)
    .at(-1)

type PlanSuiAddressBalanceSendInput = {
  amount: bigint
  gasBudget: bigint
  suiCoins: readonly SuiCoinObject[]
  suiAddressBalance: bigint
  /** Present for a non-SUI token send. */
  token?: {
    coins: readonly SuiCoinObject[]
    addressBalance: bigint
  }
}

/** Gas coins covering `gasBudget`: prefers one smallest covering coin, else smashes multiple SUI coins. */
const selectSuiGasCoins = (suiCoins: readonly SuiCoinObject[], gasBudget: bigint): SuiCoinObject[] | undefined => {
  const single = findSuiGasCoin(suiCoins, gasBudget)
  if (single) return [single]
  const smashed = takeSuiCoins(suiCoins, gasBudget)
  return sumBalances(smashed) >= gasBudget ? smashed : undefined
}

const isTransportError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  // GraphQL response errors (HTTP 200 with `errors[]`) and structured non-transport
  // RPC codes are application rejections, never transport outages.
  if ('errors' in error && Array.isArray((error as { errors?: unknown }).errors)) return false
  if (error.name === 'SuiGraphQLClientError') return false
  const code = (error as { code?: unknown }).code
  if (typeof code === 'string') {
    if (/^(UNAVAILABLE|DEADLINE_EXCEEDED|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/.test(code)) {
      return true
    }
    if (code === 'INTERNAL') {
      const cause = (error as { cause?: unknown }).cause
      return (
        (cause instanceof TypeError && /fetch|network/i.test(cause.message)) ||
        /\b(fetch failed|failed to fetch|network error|load failed)\b/i.test(error.message)
      )
    }
    return false
  }
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return true
  if (error instanceof TypeError && /fetch|network/i.test(error.message)) return true
  const status = (error as { status?: unknown }).status
  if (typeof status === 'number') return status === 429 || status >= 500
  return /\b(fetch failed|network error|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|HTTP (?:429|5\d\d))\b/i.test(
    error.message
  )
}

const fundingShapeKey = (plan: SuiAddressBalanceFunding): string =>
  JSON.stringify({
    coinInputs: plan.coinInputs.map(c => c.coinObjectId),
    hasWithdraw: plan.withdrawAmount > 0n,
    hasGasCoinSplit: plan.gasCoinAmount > 0n,
    gasPayment: plan.gasPayment.map(c => c.coinObjectId),
  })

/**
 * Splits a send between owned coin objects and SIP-58 address balances: owned
 * coins are spent first and the address balance covers the shortfall. Gas is
 * paid whole from one source, SUI coin object(s) or the SUI address balance,
 * because Sui cannot charge it across both.
 *
 * Throws `not-enough-funds` when no such split exists.
 */
export const planSuiAddressBalanceSend = ({
  amount,
  gasBudget,
  suiCoins,
  suiAddressBalance,
  token,
}: PlanSuiAddressBalanceSendInput): SuiAddressBalanceFunding => {
  if (token) {
    const coinInputs = takeSuiCoins(token.coins, amount)
    const withdrawAmount = maxBigInt(amount - sumBalances(coinInputs), 0n)
    const gasPayment = selectSuiGasCoins(suiCoins, gasBudget)
    if (withdrawAmount > token.addressBalance || (!gasPayment && suiAddressBalance < gasBudget)) {
      throw new BuildKeysignPayloadError('not-enough-funds')
    }
    return {
      coinInputs,
      withdrawAmount,
      gasCoinAmount: 0n,
      gasPayment: gasPayment ?? [],
    }
  }

  if (suiAddressBalance >= gasBudget) {
    const coinInputs = takeSuiCoins(suiCoins, amount)
    const withdrawAmount = maxBigInt(amount - sumBalances(coinInputs), 0n)
    if (withdrawAmount > suiAddressBalance - gasBudget) {
      throw new BuildKeysignPayloadError('not-enough-funds')
    }
    return { coinInputs, withdrawAmount, gasCoinAmount: 0n, gasPayment: [] }
  }

  const withdrawAmount = minBigInt(suiAddressBalance, amount)
  const gasCoinAmount = amount - withdrawAmount
  const gasPayment = takeSuiCoins(suiCoins, gasBudget + gasCoinAmount)
  if (sumBalances(gasPayment) < gasBudget + gasCoinAmount) {
    throw new BuildKeysignPayloadError('not-enough-funds')
  }
  return { coinInputs: [], withdrawAmount, gasCoinAmount, gasPayment }
}

// gRPC reports "InsufficientGas", GraphQL "Insufficient Gas."
const suiInsufficientGasMessage = /^Insufficient ?Gas\.?$/

type SimulatedGasBudget = {
  budget: bigint
  /** The transaction simulated cleanly at the budget it was built with. */
  succeeded: boolean
  underBudgeted: boolean
}

const getSimulatedGasBudget = (simulation: SuiTransactionResultLike, simulatedBudget: bigint): SimulatedGasBudget => {
  const transaction = getSuiResultTransaction(simulation)
  if (!isSuiExecutionSuccess(simulation)) {
    const gasUsed = transaction?.effects?.gasUsed
    const isInsufficientGas = suiInsufficientGasMessage.test(transaction?.status?.error?.message ?? '')
    const raisedBudget = gasUsed && isInsufficientGas ? getSuiSimulatedGasBudget(gasUsed) : 0n
    if (raisedBudget > simulatedBudget) return { budget: raisedBudget, succeeded: false, underBudgeted: true }
    throw new Error(`Sui address-balance send failed simulation: ${describeSuiExecutionFailure(simulation)}`)
  }
  return {
    budget: getSuiSimulatedGasBudget(shouldBePresent(transaction?.effects?.gasUsed, 'Sui simulated gas usage')),
    succeeded: true,
    underBudgeted: false,
  }
}

const randomU32 = (): number => {
  const bytes = randomBytes(4)
  return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0)
}

export type SuiAddressBalanceSendResult = {
  signData: KeysignPayload['signData']
  amount: bigint
}

/**
 * The `signSui` payload for a Sui send that owned coin objects alone cannot
 * fund but owned coins plus SIP-58 address balances can, or `undefined` when
 * the WalletCore `Pay` / `PaySui` path applies (no address balance, or owned
 * coins already cover amount and gas).
 *
 * The bytes are priced by simulation and rebuilt at the simulated budget; if
 * the funding plan changes between draft and final budget, the final PTB is
 * re-simulated. Only positively identified transport failures fall back to the
 * padded default budget (never below the budget being simulated); execution or
 * RPC rejections fail closed before keysign.
 */
export const getSuiAddressBalanceSendSignData = async (
  keysignPayload: KeysignPayload,
  options?: { sendMaxAmount?: boolean; skipCoinOnlyCheck?: boolean }
): Promise<SuiAddressBalanceSendResult | undefined> => {
  const coin = getKeysignCoin(keysignPayload)
  const owner = coin.address
  const tokenCoinType = coin.id && !isSameSuiCoinType(coin.id, suiNativeCoinType) ? coin.id : undefined
  const coinType = tokenCoinType ?? suiNativeCoinType
  const requestedAmount = BigInt(keysignPayload.toAmount)
  const sendMaxAmount = Boolean(options?.sendMaxAmount)
  const client = getSuiClient()

  const listCoins = () =>
    Promise.all([
      listAllSuiCoins({ client, owner, coinType: suiNativeCoinType }),
      tokenCoinType ? listAllSuiCoins({ client, owner, coinType: tokenCoinType }) : [],
    ])

  const isCoveredByCoins = (suiCoins: readonly SuiCoinObject[], tokenCoins: readonly SuiCoinObject[]) =>
    tokenCoinType
      ? coversWithCoins(tokenCoins, requestedAmount) && findSuiGasCoin(suiCoins, suiGasBudget) !== undefined
      : coversWithCoins(suiCoins, requestedAmount + suiGasBudget)

  const balanceProbe = await attempt(() =>
    Promise.all([
      client.getBalance({ owner, coinType: suiNativeCoinType }),
      tokenCoinType ? client.getBalance({ owner, coinType: tokenCoinType }) : undefined,
    ])
  )
  if ('error' in balanceProbe) {
    if (!options?.skipCoinOnlyCheck) {
      const [suiCoins, tokenCoins] = await listCoins()
      if (isCoveredByCoins(suiCoins, tokenCoins)) return undefined
    }
    throw balanceProbe.error
  }
  const [suiBalance, tokenBalance] = balanceProbe.data
  const suiAddressBalance = BigInt(suiBalance.balance.addressBalance ?? 0)
  const tokenAddressBalance = BigInt(tokenBalance?.balance.addressBalance ?? 0)
  if (suiAddressBalance === 0n && tokenAddressBalance === 0n) return undefined

  const [suiCoins, tokenCoins] = await listCoins()

  if (!options?.skipCoinOnlyCheck && isCoveredByCoins(suiCoins, tokenCoins)) {
    return undefined
  }

  if (keysignPayload.memo) {
    throw new Error('Sui transactions do not support a memo')
  }

  const [{ systemState }, { chainIdentifier }] = await Promise.all([
    client.core.getCurrentSystemState(),
    client.core.getChainIdentifier(),
  ])
  const nonce = randomU32()
  const maxNativeCoins = sumBalances(takeSuiCoins(suiCoins, requestedAmount + suiGasBudget))
  const maxNativeSpendable = maxNativeCoins + suiAddressBalance

  const resolveAmount = (gasBudget: bigint): bigint => {
    if (tokenCoinType || !sendMaxAmount) return requestedAmount
    const availableForSend = maxNativeSpendable - gasBudget
    if (availableForSend <= 0n) {
      throw new BuildKeysignPayloadError('not-enough-funds')
    }
    return minBigInt(requestedAmount, availableForSend)
  }

  const computeDraftBudget = (): bigint => {
    if (tokenCoinType) {
      const maxSuiForGas = maxBigInt(sumBalances(takeSuiCoins(suiCoins, suiGasBudget)), suiAddressBalance)
      if (maxSuiForGas < suiMinGasBudget) {
        throw new BuildKeysignPayloadError('not-enough-funds')
      }
      return minBigInt(suiGasBudget, maxSuiForGas)
    }
    // Gas on Sui must come whole from one source: either SUI coins or SUI addressBalance.
    const maxTotalHeadroom = sendMaxAmount ? maxNativeSpendable - 1n : maxNativeSpendable - requestedAmount
    const gasFromAddressBalance = minBigInt(suiAddressBalance, maxTotalHeadroom)
    const minFromCoins = sendMaxAmount ? 0n : maxBigInt(requestedAmount - suiAddressBalance, 0n)
    const gasFromCoins = minBigInt(maxBigInt(maxNativeCoins - minFromCoins, 0n), maxTotalHeadroom)
    const headroom = maxBigInt(gasFromAddressBalance, gasFromCoins)
    if (headroom < suiMinGasBudget) {
      throw new BuildKeysignPayloadError('not-enough-funds')
    }
    return minBigInt(suiGasBudget, headroom)
  }

  const buildForBudget = async (gasBudget: bigint) => {
    const effectiveAmount = resolveAmount(gasBudget)
    const plan = planSuiAddressBalanceSend({
      amount: effectiveAmount,
      gasBudget,
      suiCoins,
      suiAddressBalance,
      token: tokenCoinType ? { coins: tokenCoins, addressBalance: tokenAddressBalance } : undefined,
    })
    const bytes = await buildSuiAddressBalanceTransfer({
      ...plan,
      sender: owner,
      recipient: keysignPayload.toAddress,
      coinType,
      amount: effectiveAmount,
      gasPrice: BigInt(systemState.referenceGasPrice),
      gasBudget,
      epoch: BigInt(systemState.epoch),
      chainIdentifier,
      nonce,
    })
    return { bytes, plan, effectiveAmount }
  }

  const simulateForBudget = async (txBytes: Uint8Array, simulatedBudget: bigint): Promise<SimulatedGasBudget> => {
    const simulation = await attempt(() =>
      client.simulateTransaction({
        transaction: txBytes,
        include: { effects: true },
      })
    )
    if ('error' in simulation) {
      if (!isTransportError(simulation.error)) {
        throw simulation.error
      }
      // Never below the budget being simulated: after an out-of-gas run it was
      // raised past the padded default, and lowering it would sign a budget
      // already shown to be too small.
      return {
        budget: maxBigInt(
          simulatedBudget,
          getSuiSimulatedGasBudget({
            computationCost: suiGasBudget.toString(),
          })
        ),
        succeeded: false,
        underBudgeted: false,
      }
    }
    return getSimulatedGasBudget(simulation.data, simulatedBudget)
  }

  const toResult = (draft: Awaited<ReturnType<typeof buildForBudget>>): SuiAddressBalanceSendResult => ({
    signData: {
      case: 'signSui',
      value: create(SignSuiSchema, {
        unsignedTxMsg: toBase64(draft.bytes),
      }),
    },
    amount: draft.effectiveAmount,
  })

  const maxSimulationRounds = 3
  let currentBudget = computeDraftBudget()
  let simulated = await buildForBudget(currentBudget)

  for (let round = 0; round < maxSimulationRounds; round += 1) {
    const { budget: nextBudget, succeeded, underBudgeted } = await simulateForBudget(simulated.bytes, currentBudget)
    let candidate: Awaited<ReturnType<typeof buildForBudget>>
    try {
      candidate = await buildForBudget(nextBudget)
    } catch (error) {
      // Only a draft that simulated cleanly may be signed at its own budget: a
      // transport fallback never ran it, so its budget is unproven.
      if (
        succeeded &&
        nextBudget > currentBudget &&
        error instanceof BuildKeysignPayloadError &&
        error.type === 'not-enough-funds'
      ) {
        return toResult(simulated)
      }
      throw error
    }
    const shapeChanged = fundingShapeKey(candidate.plan) !== fundingShapeKey(simulated.plan)
    simulated = candidate
    currentBudget = nextBudget
    // A budget raised after an out-of-gas run is unproven until it simulates cleanly.
    if (!shapeChanged && !underBudgeted) {
      return toResult(simulated)
    }
  }

  throw new Error(`Sui address-balance gas funding did not converge after ${maxSimulationRounds} simulations`)
}
