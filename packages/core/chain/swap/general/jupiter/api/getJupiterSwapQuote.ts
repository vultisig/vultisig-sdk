import { PublicKey } from '@solana/web3.js'
import { Chain } from '@vultisig/core-chain/Chain'
import { assertSafeSolanaSwapTransactionBase64 } from '@vultisig/core-chain/chains/solana/assertSafeSolanaSwapInstructions'
import { withSolanaRpcTimeout } from '@vultisig/core-chain/chains/solana/rpcTimeout'
import { solanaConfig } from '@vultisig/core-chain/chains/solana/solanaConfig'
import { getSolanaTokenAccountRent } from '@vultisig/core-chain/chains/solana/tokenAccountRent'
import { AccountCoin } from '@vultisig/core-chain/coin/AccountCoin'
import { GeneralSwapQuote } from '@vultisig/core-chain/swap/general/GeneralSwapQuote'
import {
  getJupiterConfig,
  type JupiterAffiliateConfig,
  jupiterFeeOwnerAddress,
  normalizeJupiterBaseUrl,
} from '@vultisig/core-chain/swap/general/jupiter/config'
import { JupiterSwapEnabledChain } from '@vultisig/core-chain/swap/general/jupiter/JupiterSwapEnabledChains'
import { assertJupiterPriceImpactWithinCeiling } from '@vultisig/core-chain/swap/general/priceImpactGuard'
import { attempt, withFallback } from '@vultisig/lib-utils/attempt'
import { TransferDirection } from '@vultisig/lib-utils/TransferDirection'

import { deriveJupiterFeeAccount, jupiterFeeAccountExists, prependJupiterFeeAta } from './jupiterFeeAta'

/** Canonical wrapped-SOL mint, used as the mint address for native SOL legs. */
const solanaNativeMint = 'So11111111111111111111111111111111111111112'

/** Jupiter default slippage when the caller does not override (bps). */
const DEFAULT_JUPITER_SLIPPAGE_BPS = 50

type Input = Record<TransferDirection, AccountCoin<JupiterSwapEnabledChain>> & {
  amount: bigint
  /** VULT-scaled affiliate fee in bps. `0` disables the platform fee entirely. */
  affiliateBps?: number
  jupiterConfig?: JupiterAffiliateConfig
  /** Slippage tolerance in bps (e.g. 50 = 0.5%). Defaults to 50. */
  slippageBps?: number
}

type JupiterPlatformFee = {
  amount?: string
  feeBps?: number
}

type JupiterQuoteResponse = {
  inputMint: string
  inAmount: string
  outputMint: string
  outAmount: string
  otherAmountThreshold?: string
  swapMode?: string
  slippageBps?: number
  priceImpactPct?: string
  platformFee?: JupiterPlatformFee | null
  routePlan?: unknown[]
}

type JupiterSwapResponse = {
  swapTransaction?: string
  lastValidBlockHeight?: number
}

const mintFor = ({ id }: AccountCoin): string => id ?? solanaNativeMint

const requestJson = async <T>(url: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(url, init)
  const rawText = await response.text().catch(() => '')

  if (!response.ok) {
    const hint = rawText ? ` ${rawText.slice(0, 200)}` : ''
    throw new Error(`Jupiter request failed (${response.status}): ${response.statusText}${hint}`)
  }

  try {
    return JSON.parse(rawText) as T
  } catch {
    throw new Error('Jupiter returned a non-JSON response.')
  }
}

/**
 * Rent the prepended fee-ATA create will charge: none once the ATA exists,
 * which is every swap after the first with the same fee owner and output mint
 * (the ATA is derived from both). A failed or unanswered existence read quotes
 * the rent, so the estimate errs high instead of failing or stalling a quote
 * over a display figure.
 */
const getFeeAccountRent = async (feeAccount: string): Promise<bigint> => {
  const exists = await withFallback(
    attempt(() => withSolanaRpcTimeout(jupiterFeeAccountExists(feeAccount), 'getAccountInfo')),
    false
  )

  return exists ? 0n : getSolanaTokenAccountRent()
}

/**
 * Fetch a Solana same-chain swap quote from Jupiter and build the signed-tx
 * payload the keysign pipeline expects.
 *
 * Affiliate fee: when `affiliateBps > 0`, `platformFeeBps` is sent on the quote.
 * The fee ATA (output mint, owner = `jupiterConfig.feeOwner` or
 * `jupiterFeeOwnerAddress`) is derived, passed to `/swap` as `feeAccount`, and
 * an idempotent create instruction is prepended to the returned transaction
 * only when the quote actually returns a non-zero `platformFee.amount`. When
 * `affiliateBps` is 0 (e.g. an Ultimate-tier VULT holder) or Jupiter floors the
 * fee to zero, no fee account is touched. The quoted `networkFee` includes the
 * fee ATA's rent only when that ATA does not exist yet.
 */
export const getJupiterSwapQuote = async ({
  from,
  to,
  amount,
  affiliateBps = 0,
  jupiterConfig,
  slippageBps = DEFAULT_JUPITER_SLIPPAGE_BPS,
}: Input): Promise<GeneralSwapQuote> => {
  const { baseUrl: configuredBaseUrl } = getJupiterConfig()
  const baseUrl = normalizeJupiterBaseUrl(jupiterConfig?.baseUrl) ?? configuredBaseUrl
  const feeOwner = jupiterConfig?.feeOwner?.trim() || jupiterFeeOwnerAddress

  const inputMint = mintFor(from)
  const outputMint = mintFor(to)

  const requestsPlatformFee = affiliateBps > 0

  const quoteParams = new URLSearchParams({
    swapMode: 'ExactIn',
    inputMint,
    outputMint,
    amount: amount.toString(),
    slippageBps: slippageBps.toString(),
  })
  if (requestsPlatformFee) {
    quoteParams.set('platformFeeBps', affiliateBps.toString())
  }

  const quoteResponse = await requestJson<JupiterQuoteResponse>(`${baseUrl}/swap/v1/quote?${quoteParams.toString()}`, {
    headers: { Accept: 'application/json' },
  })

  // Price-impact ceiling (fund-safety, audit finding SOL-02). Jupiter's
  // priceImpactPct is a FRACTION ("0.05" = 5%); refuse to build a signable
  // swap transaction above the ceiling — a thin-pool / sandwich-bait quote
  // that would lose most of the user's funds. Fail-safe: a missing /
  // unparsable impact passes (see evaluatePriceImpactPercent).
  assertJupiterPriceImpactWithinCeiling(quoteResponse.priceImpactPct)

  // Gate the fee-account flow on the actually quoted fee, not just the requested
  // bps: Jupiter can floor `platformFee.amount` to 0 (tiny amounts, route with no
  // fee-eligible mint) even when we asked for a fee. Deriving a fee account and
  // paying ATA rent for a zero fee would break the "no fee account when the fee
  // floors to zero" contract. Require both a requested fee and a non-zero quoted
  // amount before touching the fee account.
  const swapFeeAmount = BigInt(quoteResponse.platformFee?.amount ?? '0')
  const chargesFee = requestsPlatformFee && swapFeeAmount > 0n
  const quoteForSwap = chargesFee ? quoteResponse : { ...quoteResponse, platformFee: undefined }

  // The fee mint is the OUTPUT mint (ExactIn). Derive the fee ATA up front so
  // it can be sent to /swap and so we know which program owns it for the
  // prepended create instruction.
  const feeAccountInfo = chargesFee ? await deriveJupiterFeeAccount({ outputMint, feeOwner }) : undefined

  const [swapResponse, feeAccountRent] = await Promise.all([
    requestJson<JupiterSwapResponse>(`${baseUrl}/swap/v1/swap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        quoteResponse: quoteForSwap,
        userPublicKey: from.address,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        ...(feeAccountInfo ? { feeAccount: feeAccountInfo.feeAccount } : {}),
      }),
    }),
    feeAccountInfo ? getFeeAccountRent(feeAccountInfo.feeAccount) : 0n,
  ])

  if (!swapResponse.swapTransaction) {
    throw new Error('Jupiter swap response did not include a serialized transaction.')
  }

  // Fund-safety guard (audit finding SOL-01): the proxy-supplied transaction
  // is validated BEFORE any local mutation (fee-ATA prepend), and regardless
  // of whether a fee is charged on this swap — an unguarded no-fee response
  // was previously forwarded to signing verbatim.
  const userPubkey = new PublicKey(from.address)
  await assertSafeSolanaSwapTransactionBase64(swapResponse.swapTransaction, userPubkey)

  const data = feeAccountInfo
    ? await prependJupiterFeeAta({
        txData: swapResponse.swapTransaction,
        feeAccount: feeAccountInfo.feeAccount,
        mintPubkey: feeAccountInfo.mintPubkey,
        ownerPubkey: feeAccountInfo.ownerPubkey,
        tokenProgramId: feeAccountInfo.tokenProgramId,
        userWallet: userPubkey,
      })
    : swapResponse.swapTransaction

  // Network fee: Solana's per-signature base fee plus the fee-ATA rent when the
  // prepended create will actually pay it. Jupiter embeds its own priority fee
  // in the returned tx, which the consumer surfaces at broadcast time.
  const networkFee = BigInt(solanaConfig.baseFee) + feeAccountRent

  return {
    dstAmount: quoteResponse.outAmount,
    provider: 'jupiter',
    affiliate: {
      affiliateBps: requestsPlatformFee ? affiliateBps : 0,
      request: requestsPlatformFee ? 'included' : 'omitted',
    },
    tx: {
      solana: {
        data,
        networkFee,
        swapFee: {
          amount: swapFeeAmount,
          decimals: to.decimals,
          chain: Chain.Solana,
          id: to.id,
        },
      },
    },
  }
}
