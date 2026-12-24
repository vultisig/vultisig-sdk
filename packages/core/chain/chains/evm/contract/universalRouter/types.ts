import { UniversalRouterCommandTypeMask } from './opcodes'

/** Decoding settings for a verified target router implementation. */
export type UniversalRouterReviewOptions = {
  commandTypeMask?: UniversalRouterCommandTypeMask
  /**
   * Through 2.2, batch recipients and amounts are forwarded unchanged. In 2.3,
   * the router maps recipient sentinels and the resolved-amount sentinel.
   * Leave unset if the implementation is unknown.
   */
  permit2BatchMapping?: 'literal' | 'mapped'
}

/**
 * Aggregate swap intent extracted from a Uniswap Universal Router
 * `execute(bytes commands, bytes[] inputs, ...)` calldata.
 *
 * Addresses are lowercase hex strings. Native ETH is represented by the zero
 * address (see `NATIVE_TOKEN_ADDRESS`) — callers should translate that to the
 * chain's fee coin when displaying.
 */
export type UniversalRouterSwapIntent = {
  fromToken: string
  toToken: string
  /**
   * For exact-in flows: the user-supplied amountIn.
   * For exact-out flows: the amountInMax (upper bound the user authorized).
   */
  amountIn: bigint
  /**
   * For exact-in flows: the amountOutMin (floor the user accepted).
   * For exact-out flows: the amountOut the user is swapping to.
   */
  amountOutMin: bigint
  isExactOut: boolean
}

/**
 * Recipient written in a command the router rewrites before paying.
 * `address` is the lowercase encoded address when it is not one of those sentinels.
 * `unspecified` means the swap has no single attributable output recipient.
 * V4 output can be split across multiple takes, including portion takes.
 */
export type UniversalRouterRecipient =
  | { kind: 'msgSender' }
  | { kind: 'router' }
  | { kind: 'address'; address: string }
  | { kind: 'unspecified' }

/**
 * An exact amount field.
 * `contractBalance` is the router balance sentinel (`1 << 255`).
 * `resolved` is `uint128` max, which the router replaces with the RESOLVE register.
 * `openDelta` is a zero V4 specified amount, which means the pool manager's open credit or debt.
 * Minimums, caps, and portions are not represented by this type.
 */
export type UniversalRouterAmount =
  | { kind: 'literal'; value: bigint }
  | { kind: 'contractBalance' }
  | { kind: 'resolved' }
  | { kind: 'openDelta' }

/** Permit2 allowance. `unlimited` is `uint160` max. */
export type UniversalRouterAllowance = { kind: 'literal'; value: bigint } | { kind: 'unlimited' }

export type UniversalRouterPayer = 'user' | 'router' | 'unspecified'

/** Every V4 settle and take, with its position in the action list. */
export type UniversalRouterV4Payment = { actionIndex: number; token: string } & (
  | { kind: 'settle'; payer: 'user' | 'router'; amount: UniversalRouterAmount }
  | { kind: 'settleAll'; payer: 'user'; amountMaximum: bigint }
  | { kind: 'take'; recipient: UniversalRouterRecipient; amount: UniversalRouterAmount }
  | { kind: 'takeAll'; recipient: UniversalRouterRecipient; amountMinimum: bigint }
  | { kind: 'takePortion'; recipient: UniversalRouterRecipient; bips: bigint }
)

/**
 * One swap command. `amountIn` is the exact input or, for exact-out, the input
 * maximum. `amountOutMin` is the output floor or, for exact-out, the exact output.
 */
export type UniversalRouterReviewedSwap = {
  fromToken: string
  toToken: string
  amountIn: UniversalRouterAmount
  amountOutMin: UniversalRouterAmount
  isExactOut: boolean
  recipient: UniversalRouterRecipient
  payer: UniversalRouterPayer
} & (
  | { protocol: 'v2' | 'v3' }
  | {
      protocol: 'v4'
      /** All payments, including unrelated currencies and fees, in execution order. */
      v4Payments: UniversalRouterV4Payment[]
    }
)

export type UniversalRouterPermit2Pull = {
  /** Encoded owner. The router requires this to be the caller and does not rewrite sentinels. */
  from: string
  token: string
  recipient: UniversalRouterRecipient
  amount: UniversalRouterAmount
}

export type UniversalRouterPermitDetails = {
  token: string
  allowance: UniversalRouterAllowance
  expiration: bigint
  nonce: bigint
}

export type UniversalRouterReviewAction =
  | { kind: 'swap'; swap: UniversalRouterReviewedSwap }
  | {
      kind: 'payment'
      payment: 'permit2Transfer'
      /** Pulls the caller's tokens through Permit2. */
      source: 'user'
      token: string
      recipient: UniversalRouterRecipient
      amount: UniversalRouterAmount
    }
  | {
      kind: 'payment'
      payment: 'transfer' | 'wrap' | 'unwrapExact'
      /** Moves tokens or ETH already held by the router. */
      source: 'router'
      token: string
      recipient: UniversalRouterRecipient
      amount: UniversalRouterAmount
    }
  | {
      kind: 'payment'
      payment: 'sweep' | 'unwrap'
      /** Sends the router's entire balance when it is at least `amountMinimum`. */
      source: 'router'
      token: string
      recipient: UniversalRouterRecipient
      amountMinimum: bigint
    }
  | {
      kind: 'payment'
      payment: 'payPortion'
      /** Sends `bips` / 10_000 of the router's token balance. */
      source: 'router'
      token: string
      recipient: UniversalRouterRecipient
      bips: bigint
    }
  | {
      kind: 'payment'
      payment: 'payPortionFull'
      /** Sends `portion` / 10^18 of the router's token balance. */
      source: 'router'
      token: string
      recipient: UniversalRouterRecipient
      portion: bigint
    }
  | { kind: 'permit2Batch'; source: 'user'; transfers: UniversalRouterPermit2Pull[] }
  | {
      kind: 'permit2Allowance'
      token: string
      /** Signed spender. The router forwards it to Permit2 and does not rewrite address(1) or address(2). */
      spender: Extract<UniversalRouterRecipient, { kind: 'address' }>
      allowance: UniversalRouterAllowance
      expiration: bigint
      nonce: bigint
      sigDeadline: bigint
    }
  | {
      kind: 'permit2AllowanceBatch'
      /** Signed spender. The router forwards it to Permit2 and does not rewrite address(1) or address(2). */
      spender: Extract<UniversalRouterRecipient, { kind: 'address' }>
      sigDeadline: bigint
      details: UniversalRouterPermitDetails[]
    }
  | {
      kind: 'acrossDeposit'
      depositor: string
      recipient: string
      inputToken: string
      outputToken: string
      inputAmount: UniversalRouterAmount
      outputAmount: bigint
      destinationChainId: bigint
      useNative: boolean
    }
  | { kind: 'resolve'; resolver: string }
  | { kind: 'subPlan'; commands: UniversalRouterReviewCommand[] }
  | { kind: 'unrecognized' }

export type UniversalRouterReviewCommand = {
  opcode: number
  allowRevert: boolean
  action: UniversalRouterReviewAction
}

export type UniversalRouterReview = { kind: 'invalid' } | { kind: 'decoded'; commands: UniversalRouterReviewCommand[] }
