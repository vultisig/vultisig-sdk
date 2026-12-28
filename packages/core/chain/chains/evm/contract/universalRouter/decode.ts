import { AbiCoder, getBytes, hexlify, id, Interface } from 'ethers'

import {
  ALLOW_REVERT_FLAG,
  COMMAND_TYPE_MASK,
  CONTRACT_BALANCE_SENTINEL,
  LEGACY_COMMAND_TYPE_MASK,
  NATIVE_TOKEN_ADDRESS,
  PERMIT2_UNLIMITED_ALLOWANCE,
  UNIVERSAL_ROUTER_ADDRESS_THIS,
  UNIVERSAL_ROUTER_MSG_SENDER,
  UniversalRouterCommandTypeMask,
  URCommand,
  USE_RESOLVED_AMOUNT_SENTINEL,
  V4Action,
} from './opcodes'
import {
  UniversalRouterAllowance,
  UniversalRouterAmount,
  UniversalRouterPermit2Pull,
  UniversalRouterPermitDetails,
  UniversalRouterRecipient,
  UniversalRouterReview,
  UniversalRouterReviewAction,
  UniversalRouterReviewCommand,
  UniversalRouterReviewedSwap,
  UniversalRouterReviewOptions,
  UniversalRouterSwapIntent,
  UniversalRouterV4Payment,
} from './types'

/**
 * Universal Router exposes two `execute` variants — one with a deadline and
 * one without. Both take `(bytes commands, bytes[] inputs)` as the first two
 * arguments, which is all we need to decode swap intent.
 */
const executeSignatures = ['execute(bytes,bytes[],uint256)', 'execute(bytes,bytes[])']
const executeSelectors = new Set(executeSignatures.map(signature => id(signature).slice(0, 10)))
const coder = AbiCoder.defaultAbiCoder()
const urInterface = new Interface(executeSignatures.map(signature => `function ${signature}`))

type SwapEntry = {
  fromToken: string
  toToken: string
  amountIn: bigint
  amountOutMin: bigint
  isExactOut: boolean
}

type ClassicSwapEntry = SwapEntry & {
  recipient: string
  payerIsUser: boolean
}

type SwapCommandState = {
  swaps: SwapEntry[]
  wrapEthAmount: bigint | null
  sawUnwrapWeth: boolean
  sawKnownCommand: boolean
}

type SwapIntentDraft = UniversalRouterSwapIntent & {
  first: SwapEntry
  last: SwapEntry
}

const normalize = (addr: string): string => addr.toLowerCase()

/** Bit 6 is ignored by legacy routers but is part of the opcode on newer routers. */
const commandOpcode = (command: number, mask?: UniversalRouterCommandTypeMask): number | null => {
  if (mask === LEGACY_COMMAND_TYPE_MASK || mask === COMMAND_TYPE_MASK) return command & mask
  return command & 0x40 ? null : command & COMMAND_TYPE_MASK
}

const firstAddressInV3Path = (path: string): string => {
  const bytes = getBytes(path)
  if (bytes.length < 20) return ''
  return normalize(hexlify(bytes.slice(0, 20)))
}

const lastAddressInV3Path = (path: string): string => {
  const bytes = getBytes(path)
  if (bytes.length < 20) return ''
  return normalize(hexlify(bytes.slice(bytes.length - 20)))
}

const safeDecode = <T>(fn: () => T): T | null => {
  try {
    return fn()
  } catch {
    return null
  }
}

/**
 * Accept a layout only when re-encoding it reproduces the input. V4 swap
 * params grew a price-limit field, and the older layout also decodes the new
 * bytes with the amounts in the wrong position. Extra trailing bytes still match.
 */
const decodeLayout = (input: string, type: string): unknown | null => {
  const decoded = safeDecode(() => coder.decode([type], input))
  if (!decoded) return null
  const encoded = safeDecode(() => coder.encode([type], [decoded[0]]))
  if (!encoded || !input.toLowerCase().startsWith(encoded.toLowerCase())) return null
  return decoded[0]
}

const readStatic = (input: string, types: string[]) => {
  if (getBytes(input).length < types.length * 32) return null
  return safeDecode(() => coder.decode(types, input))
}

const decodeV2Swap = (input: string, isExactOut: boolean): ClassicSwapEntry | null => {
  const decoded = safeDecode(() => coder.decode(['address', 'uint256', 'uint256', 'address[]', 'bool'], input))
  if (!decoded) return null
  const [recipient, amountA, amountB, path, payerIsUser] = decoded as unknown as [
    string,
    bigint,
    bigint,
    string[],
    boolean,
  ]
  const routing = { recipient: normalize(recipient), payerIsUser }
  if (!Array.isArray(path) || path.length < 2) return null
  const fromToken = normalize(path[0])
  const toToken = normalize(path[path.length - 1])
  return isExactOut
    ? {
        ...routing,
        fromToken,
        toToken,
        amountIn: amountB,
        amountOutMin: amountA,
        isExactOut: true,
      }
    : {
        ...routing,
        fromToken,
        toToken,
        amountIn: amountA,
        amountOutMin: amountB,
        isExactOut: false,
      }
}

const decodeV3Swap = (input: string, isExactOut: boolean): ClassicSwapEntry | null => {
  const decoded = safeDecode(() => coder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], input))
  if (!decoded) return null
  const [recipient, amountA, amountB, path, payerIsUser] = decoded as unknown as [
    string,
    bigint,
    bigint,
    string,
    boolean,
  ]
  const routing = { recipient: normalize(recipient), payerIsUser }
  if (path.length < 88 || (path.length - 42) % 46 !== 0) return null
  const fromToken = firstAddressInV3Path(path)
  const toToken = lastAddressInV3Path(path)
  if (!fromToken || !toToken) return null
  // V3 encodes the path in swap direction for exact-in, and reversed for
  // exact-out (tokenOut first). Flip so that fromToken/toToken always match
  // the user's perspective.
  if (isExactOut) {
    return {
      ...routing,
      fromToken: toToken,
      toToken: fromToken,
      amountIn: amountB,
      amountOutMin: amountA,
      isExactOut: true,
    }
  }
  return {
    ...routing,
    fromToken,
    toToken,
    amountIn: amountA,
    amountOutMin: amountB,
    isExactOut: false,
  }
}

const POOL_KEY_TYPE = '(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)'
const PATH_KEY_TYPE = '(address intermediateCurrency, uint24 fee, int24 tickSpacing, address hooks, bytes hookData)'
const V4_EXACT_IN_SINGLE = [
  `tuple(${POOL_KEY_TYPE} poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, bytes hookData)`,
  `tuple(${POOL_KEY_TYPE} poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, uint256 minHopPriceX36, bytes hookData)`,
]
const V4_EXACT_OUT_SINGLE = [
  `tuple(${POOL_KEY_TYPE} poolKey, bool zeroForOne, uint128 amountOut, uint128 amountInMaximum, bytes hookData)`,
  `tuple(${POOL_KEY_TYPE} poolKey, bool zeroForOne, uint128 amountOut, uint128 amountInMaximum, uint256 minHopPriceX36, bytes hookData)`,
]
const V4_EXACT_IN = [
  `tuple(address currencyIn, ${PATH_KEY_TYPE}[] path, uint128 amountIn, uint128 amountOutMinimum)`,
  `tuple(address currencyIn, ${PATH_KEY_TYPE}[] path, uint256[] minHopPriceX36, uint128 amountIn, uint128 amountOutMinimum)`,
]
const V4_EXACT_OUT = [
  `tuple(address currencyOut, ${PATH_KEY_TYPE}[] path, uint128 amountOut, uint128 amountInMaximum)`,
  `tuple(address currencyOut, ${PATH_KEY_TYPE}[] path, uint256[] minHopPriceX36, uint128 amountOut, uint128 amountInMaximum)`,
]

type V4SingleParams = {
  poolKey: { currency0: string; currency1: string }
  zeroForOne: boolean
  amountIn: bigint
  amountOutMinimum: bigint
  amountOut: bigint
  amountInMaximum: bigint
}

type V4PathParams = {
  currencyIn: string
  currencyOut: string
  path: { intermediateCurrency: string }[]
  amountIn: bigint
  amountOutMinimum: bigint
  amountOut: bigint
  amountInMaximum: bigint
}

const firstMatchingLayout = (params: string, types: string[]): unknown | null => {
  for (const type of types) {
    const decoded = decodeLayout(params, type)
    if (decoded) return decoded
  }
  return null
}

const v4SingleTokens = ({ poolKey, zeroForOne }: V4SingleParams) => ({
  fromToken: normalize(zeroForOne ? poolKey.currency0 : poolKey.currency1),
  toToken: normalize(zeroForOne ? poolKey.currency1 : poolKey.currency0),
})

const decodeV4ExactInSingle = (params: string): SwapEntry | null => {
  const decoded = firstMatchingLayout(params, V4_EXACT_IN_SINGLE) as V4SingleParams | null
  if (!decoded) return null
  return {
    ...v4SingleTokens(decoded),
    amountIn: decoded.amountIn,
    amountOutMin: decoded.amountOutMinimum,
    isExactOut: false,
  }
}

const decodeV4ExactIn = (params: string): SwapEntry | null => {
  const decoded = firstMatchingLayout(params, V4_EXACT_IN) as V4PathParams | null
  if (!decoded || !Array.isArray(decoded.path) || decoded.path.length === 0) return null
  return {
    fromToken: normalize(decoded.currencyIn),
    toToken: normalize(decoded.path[decoded.path.length - 1].intermediateCurrency),
    amountIn: decoded.amountIn,
    amountOutMin: decoded.amountOutMinimum,
    isExactOut: false,
  }
}

const decodeV4ExactOutSingle = (params: string): SwapEntry | null => {
  const decoded = firstMatchingLayout(params, V4_EXACT_OUT_SINGLE) as V4SingleParams | null
  if (!decoded) return null
  return {
    ...v4SingleTokens(decoded),
    amountIn: decoded.amountInMaximum,
    amountOutMin: decoded.amountOut,
    isExactOut: true,
  }
}

const decodeV4ExactOut = (params: string): SwapEntry | null => {
  const decoded = firstMatchingLayout(params, V4_EXACT_OUT) as V4PathParams | null
  if (!decoded || !Array.isArray(decoded.path) || decoded.path.length === 0) return null
  // For exact-out, the first PathKey's intermediateCurrency is the token the
  // user spends; the path walks forward to currencyOut.
  return {
    fromToken: normalize(decoded.path[0].intermediateCurrency),
    toToken: normalize(decoded.currencyOut),
    amountIn: decoded.amountInMaximum,
    amountOutMin: decoded.amountOut,
    isExactOut: true,
  }
}

const decodeV4SwapInput = (input: string): SwapEntry | null => {
  const outer = safeDecode(() => coder.decode(['bytes', 'bytes[]'], input))
  if (!outer) return null
  const [actions, params] = outer as unknown as [string, string[]]
  const actionBytes = getBytes(actions)
  if (actionBytes.length !== params.length) return null

  // Walk actions in order; first swap action wins since V4 swaps only emit
  // one per command in practice. Take-All/Settle-All surround it but don't
  // change the aggregate intent.
  for (let i = 0; i < actionBytes.length; i++) {
    const action = actionBytes[i]
    const payload = params[i]
    if (action === V4Action.SWAP_EXACT_IN_SINGLE) {
      const entry = decodeV4ExactInSingle(payload)
      if (entry) return entry
    } else if (action === V4Action.SWAP_EXACT_IN) {
      const entry = decodeV4ExactIn(payload)
      if (entry) return entry
    } else if (action === V4Action.SWAP_EXACT_OUT_SINGLE) {
      const entry = decodeV4ExactOutSingle(payload)
      if (entry) return entry
    } else if (action === V4Action.SWAP_EXACT_OUT) {
      const entry = decodeV4ExactOut(payload)
      if (entry) return entry
    }
  }
  return null
}

const decodeWrapEth = (input: string): bigint | null => {
  const decoded = safeDecode(() => coder.decode(['address', 'uint256'], input))
  if (!decoded) return null
  const [, amount] = decoded as unknown as [string, bigint]
  return amount
}

type ClassicSwapCommandDecoder = (input: string) => ClassicSwapEntry | null

const CLASSIC_SWAP_COMMAND_DECODERS: Partial<Record<number, ClassicSwapCommandDecoder>> = {
  [URCommand.V2_SWAP_EXACT_IN]: input => decodeV2Swap(input, false),
  [URCommand.V2_SWAP_EXACT_OUT]: input => decodeV2Swap(input, true),
  [URCommand.V3_SWAP_EXACT_IN]: input => decodeV3Swap(input, false),
  [URCommand.V3_SWAP_EXACT_OUT]: input => decodeV3Swap(input, true),
}

const createSwapCommandState = (): SwapCommandState => ({
  swaps: [],
  wrapEthAmount: null,
  sawUnwrapWeth: false,
  sawKnownCommand: false,
})

const applySwapCommand = (state: SwapCommandState, command: number, input: string): void => {
  const decodeSwap = command === URCommand.V4_SWAP ? decodeV4SwapInput : CLASSIC_SWAP_COMMAND_DECODERS[command]
  if (decodeSwap) {
    state.sawKnownCommand = true
    const entry = decodeSwap(input)
    if (entry) state.swaps.push(entry)
    return
  }

  if (command === URCommand.WRAP_ETH) {
    state.sawKnownCommand = true
    // Only the wrap that precedes the first swap matters for the user's input
    // side; later wraps are intermediate routing.
    if (state.swaps.length === 0) state.wrapEthAmount = decodeWrapEth(input)
    return
  }

  if (command === URCommand.UNWRAP_WETH) {
    state.sawKnownCommand = true
    state.sawUnwrapWeth = true
  }
}

const collectSwapCommands = (
  commands: Uint8Array,
  inputs: string[],
  mask?: UniversalRouterCommandTypeMask
): SwapCommandState | null => {
  const state = createSwapCommandState()
  for (let i = 0; i < commands.length; i++) {
    const opcode = commandOpcode(commands[i], mask)
    if (opcode === null) return null
    applySwapCommand(state, opcode, inputs[i])
  }
  return state
}

const aggregateSwaps = (swaps: SwapEntry[]): SwapIntentDraft => {
  const first = swaps[0]
  const last = swaps[swaps.length - 1]
  // Uniswap's routing splits a single pair across several pool legs when that
  // gives better execution. Each leg is its own swap command but they all share
  // the same (fromToken, toToken). We detect that and sum amounts so the user
  // sees their full trade — not just one leg's share.
  const isSplitRoute =
    swaps.length > 1 && swaps.every(s => s.fromToken === first.fromToken && s.toToken === first.toToken)

  return {
    first,
    last,
    fromToken: first.fromToken,
    toToken: isSplitRoute ? first.toToken : last.toToken,
    amountIn: isSplitRoute ? swaps.reduce((sum, s) => sum + s.amountIn, 0n) : first.amountIn,
    amountOutMin: isSplitRoute ? swaps.reduce((sum, s) => sum + s.amountOutMin, 0n) : last.amountOutMin,
    isExactOut: last.isExactOut,
  }
}

const wrapReplacesAmountIn = (wrapEthAmount: bigint | null, amountIn: bigint): boolean =>
  wrapEthAmount !== null && (wrapEthAmount !== CONTRACT_BALANCE_SENTINEL || amountIn === CONTRACT_BALANCE_SENTINEL)

const applyWrappedNativeInput = (intent: SwapIntentDraft, wrapEthAmount: bigint | null): void => {
  if (wrapEthAmount === null) return

  intent.fromToken = NATIVE_TOKEN_ADDRESS
  // WRAP_ETH's amount is the user's total native input for the whole sequence.
  // The first swap leg's amountIn/amountInMax only covers that leg (wrong when
  // the swap is multi-hop or exact-out), so prefer the wrap amount whenever it
  // isn't a "use router balance" sentinel.
  if (wrapReplacesAmountIn(wrapEthAmount, intent.amountIn)) {
    intent.amountIn = wrapEthAmount
  }
}

/**
 * A resolved specified amount is chosen by RESOLVE. Summing it with a literal
 * leg hides the sentinel, so each leg is checked before aggregation. WRAP_ETH
 * replaces an exact-in amount, and that replacement is checked after it is applied.
 */
const hasResolvedSpecifiedLeg = (
  swaps: SwapEntry[],
  wrapEthAmount: bigint | null,
  aggregatedAmountIn: bigint
): boolean => {
  const wrapReplacesInput = wrapReplacesAmountIn(wrapEthAmount, aggregatedAmountIn)
  return swaps.some(swap =>
    swap.isExactOut
      ? swap.amountOutMin === USE_RESOLVED_AMOUNT_SENTINEL
      : !wrapReplacesInput && swap.amountIn === USE_RESOLVED_AMOUNT_SENTINEL
  )
}

const resolveUnwrappedNativeOutput = (intent: SwapIntentDraft, wrapEthAmount: bigint | null): string => {
  // UR emits UNWRAP_WETH for two different reasons and they have opposite
  // meanings for the user-facing output token:
  //   1. Output conversion: the final swap lands in WETH and UNWRAP_WETH
  //      converts it to native. The swap is effectively ERC20 -> NATIVE.
  //   2. Leftover refund: an exact-out flow wrapped too much ETH upfront and
  //      UNWRAP_WETH refunds the unused remainder as native. The swap output is
  //      still the last leg's ERC20 toToken.
  // We distinguish them: a leftover refund only happens AFTER a WRAP_ETH, and
  // only when the last swap's toToken is something OTHER than the wrapped-native
  // token that was the router's working asset (= first swap's fromToken). If the
  // last swap's toToken matches the wrapped native, it's an output conversion.
  const isLeftoverRefund = wrapEthAmount !== null && intent.last.toToken !== intent.first.fromToken
  return isLeftoverRefund ? intent.toToken : NATIVE_TOKEN_ADDRESS
}

/**
 * Decode Uniswap Universal Router `execute(...)` calldata into an aggregate
 * swap intent (from token, to token, amount in, amount out minimum).
 *
 * Returns `null` for calldata that is not a Universal Router execute call or
 * that contains no recognizable swap opcode. Unknown opcodes inside an
 * otherwise valid execute call are skipped rather than rejected — the router
 * frequently bundles Permit2/sweep/transfer commands around swaps. Command
 * bytes with bit 6 set require a verified target router mask.
 */
export const decodeUniversalRouterExecute = (
  calldata: string,
  mask?: UniversalRouterCommandTypeMask
): UniversalRouterSwapIntent | null => {
  if (!calldata || !calldata.startsWith('0x') || calldata.length < 10) {
    return null
  }

  const parsed = safeDecode(() => urInterface.parseTransaction({ data: calldata }))
  if (!parsed || parsed.name !== 'execute') return null

  const commandsHex = parsed.args[0] as string
  const inputs = parsed.args[1] as string[]
  const commands = getBytes(commandsHex)
  if (commands.length !== inputs.length) return null

  const commandState = collectSwapCommands(commands, inputs, mask)
  if (!commandState || !commandState.sawKnownCommand || commandState.swaps.length === 0) return null

  const intent = aggregateSwaps(commandState.swaps)
  if (hasResolvedSpecifiedLeg(commandState.swaps, commandState.wrapEthAmount, intent.amountIn)) return null
  applyWrappedNativeInput(intent, commandState.wrapEthAmount)
  if (commandState.sawUnwrapWeth) {
    intent.toToken = resolveUnwrappedNativeOutput(intent, commandState.wrapEthAmount)
  }

  // A resolved amount is chosen by an earlier RESOLVE command. Publishing the
  // sentinel word would show uint128 max as the user's trade size.
  // WRAP_ETH replaces amountIn for exact-out as well as exact-in. The check
  // below reads amountOutMin for exact-out, so a resolved wrap is rejected here.
  if (commandState.wrapEthAmount === USE_RESOLVED_AMOUNT_SENTINEL) return null
  const specifiedAmount = intent.isExactOut ? intent.amountOutMin : intent.amountIn
  if (specifiedAmount === USE_RESOLVED_AMOUNT_SENTINEL) return null

  return {
    fromToken: intent.fromToken,
    toToken: intent.toToken,
    amountIn: intent.amountIn,
    amountOutMin: intent.amountOutMin,
    isExactOut: intent.isExactOut,
  }
}

const unrecognized: UniversalRouterReviewAction = { kind: 'unrecognized' }
const MAX_REVIEW_DEPTH = 4
const PERMIT_DETAILS = 'tuple(address token, uint160 amount, uint48 expiration, uint48 nonce)'
const ACROSS_DEPOSIT =
  'tuple(address depositor, address recipient, address inputToken, address outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, address exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityDeadline, bytes message, bool useNative)'

const recipientOf = (address: string): UniversalRouterRecipient => {
  const normalized = normalize(address)
  if (normalized === UNIVERSAL_ROUTER_MSG_SENDER) return { kind: 'msgSender' }
  if (normalized === UNIVERSAL_ROUTER_ADDRESS_THIS) return { kind: 'router' }
  return { kind: 'address', address: normalized }
}

/** Permit2 receives this address unchanged, so address(1) and address(2) stay literal grantees. */
const literalAddress = (address: string): Extract<UniversalRouterRecipient, { kind: 'address' }> => ({
  kind: 'address',
  address: normalize(address),
})

const literalAmount = (value: bigint): UniversalRouterAmount => ({ kind: 'literal', value })

/** Exact amounts the router may rewrite. Minimums and portions stay literal. */
const classifySpecifiedAmount = (value: bigint, protocol: 'v2' | 'v3' | 'v4'): UniversalRouterAmount => {
  if (value === USE_RESOLVED_AMOUNT_SENTINEL) return { kind: 'resolved' }
  if (value === CONTRACT_BALANCE_SENTINEL) return { kind: 'contractBalance' }
  if (protocol === 'v4' && value === 0n) return { kind: 'openDelta' }
  return literalAmount(value)
}

const allowanceOf = (value: bigint): UniversalRouterAllowance =>
  value === PERMIT2_UNLIMITED_ALLOWANCE ? { kind: 'unlimited' } : { kind: 'literal', value }

const word = (decoded: readonly unknown[] | null, index: number): unknown => decoded?.[index]

const addressWord = (decoded: readonly unknown[] | null, index: number): string | null => {
  const value = word(decoded, index)
  return typeof value === 'string' ? value : null
}

const amountWord = (decoded: readonly unknown[] | null, index: number): bigint | null => {
  const value = word(decoded, index)
  return typeof value === 'bigint' ? value : null
}

const decodeClassicSwapReview = (
  input: string,
  protocol: 'v2' | 'v3',
  isExactOut: boolean
): UniversalRouterReviewAction => {
  const entry = (protocol === 'v2' ? decodeV2Swap : decodeV3Swap)(input, isExactOut)
  if (!entry) return unrecognized
  const swap: UniversalRouterReviewedSwap = {
    protocol,
    fromToken: entry.fromToken,
    toToken: entry.toToken,
    amountIn: isExactOut ? literalAmount(entry.amountIn) : classifySpecifiedAmount(entry.amountIn, protocol),
    amountOutMin: isExactOut
      ? classifySpecifiedAmount(entry.amountOutMin, protocol)
      : literalAmount(entry.amountOutMin),
    isExactOut: entry.isExactOut,
    recipient: recipientOf(entry.recipient),
    payer: entry.payerIsUser ? 'user' : 'router',
  }
  return { kind: 'swap', swap }
}

const routerTokenPayment = (
  payment: 'transfer' | 'wrap' | 'unwrapExact',
  token: string,
  recipient: string,
  amount: bigint
): UniversalRouterReviewAction => ({
  kind: 'payment',
  payment,
  source: 'router',
  token: normalize(token),
  recipient: recipientOf(recipient),
  amount: classifySpecifiedAmount(amount, 'v2'),
})

const decodeTransfer = (input: string): UniversalRouterReviewAction => {
  const decoded = readStatic(input, ['address', 'address', 'uint256'])
  const token = addressWord(decoded, 0)
  const recipient = addressWord(decoded, 1)
  const amount = amountWord(decoded, 2)
  if (!token || !recipient || amount === null) return unrecognized
  return routerTokenPayment('transfer', token, recipient, amount)
}

const decodePermit2Transfer = (input: string): UniversalRouterReviewAction => {
  const decoded = readStatic(input, ['address', 'address', 'uint160'])
  const token = addressWord(decoded, 0)
  const recipient = addressWord(decoded, 1)
  const amount = amountWord(decoded, 2)
  if (!token || !recipient || amount === null) return unrecognized
  return {
    kind: 'payment',
    payment: 'permit2Transfer',
    source: 'user',
    token: normalize(token),
    recipient: recipientOf(recipient),
    amount: classifySpecifiedAmount(amount, 'v2'),
  }
}

const decodeSweepOrUnwrap = (input: string, payment: 'sweep' | 'unwrap'): UniversalRouterReviewAction => {
  const native = payment === 'unwrap'
  const decoded = readStatic(input, native ? ['address', 'uint256'] : ['address', 'address', 'uint256'])
  const token = native ? NATIVE_TOKEN_ADDRESS : addressWord(decoded, 0)
  const recipient = addressWord(decoded, native ? 0 : 1)
  const amountMinimum = amountWord(decoded, native ? 1 : 2)
  if (!token || !recipient || amountMinimum === null) return unrecognized
  return {
    kind: 'payment',
    payment,
    source: 'router',
    token: normalize(token),
    recipient: recipientOf(recipient),
    amountMinimum,
  }
}

const decodeWrapOrUnwrapExact = (input: string, payment: 'wrap' | 'unwrapExact'): UniversalRouterReviewAction => {
  const decoded = readStatic(input, ['address', 'uint256'])
  const recipient = addressWord(decoded, 0)
  const amount = amountWord(decoded, 1)
  if (!recipient || amount === null) return unrecognized
  return routerTokenPayment(payment, NATIVE_TOKEN_ADDRESS, recipient, amount)
}

const decodePayPortion = (input: string, fullPrecision: boolean): UniversalRouterReviewAction => {
  const decoded = readStatic(input, ['address', 'address', 'uint256'])
  const token = addressWord(decoded, 0)
  const recipient = addressWord(decoded, 1)
  const portion = amountWord(decoded, 2)
  if (!token || !recipient || portion === null) return unrecognized
  return fullPrecision
    ? {
        kind: 'payment',
        payment: 'payPortionFull',
        source: 'router',
        token: normalize(token),
        recipient: recipientOf(recipient),
        portion,
      }
    : {
        kind: 'payment',
        payment: 'payPortion',
        source: 'router',
        token: normalize(token),
        recipient: recipientOf(recipient),
        bips: portion,
      }
}

const decodePermit2Batch = (input: string, options: UniversalRouterReviewOptions): UniversalRouterReviewAction => {
  const decoded = safeDecode(() =>
    coder.decode(['tuple(address from, address to, uint160 amount, address token)[]'], input)
  )
  const rows = decoded?.[0] as unknown as { from: string; to: string; amount: bigint; token: string }[] | undefined
  if (!Array.isArray(rows)) return unrecognized

  // The 7-bit mask was introduced before batch recipient/amount mapping. It
  // cannot identify whether a batch word will be used literally or rewritten.
  const mapping = options.commandTypeMask === LEGACY_COMMAND_TYPE_MASK ? 'literal' : options.permit2BatchMapping
  const transfers: UniversalRouterPermit2Pull[] = []
  for (const row of rows) {
    const recipient = recipientOf(row.to)
    const amount = classifySpecifiedAmount(row.amount, 'v2')
    if (!mapping && (recipient.kind !== 'address' || amount.kind !== 'literal')) return unrecognized
    transfers.push({
      from: normalize(row.from),
      token: normalize(row.token),
      recipient: mapping === 'mapped' ? recipient : literalAddress(row.to),
      amount: mapping === 'mapped' ? amount : literalAmount(row.amount),
    })
  }
  return { kind: 'permit2Batch', source: 'user', transfers }
}

const permitDetailsOf = (row: {
  token: string
  amount: bigint
  expiration: bigint
  nonce: bigint
}): UniversalRouterPermitDetails => ({
  token: normalize(row.token),
  allowance: allowanceOf(row.amount),
  expiration: row.expiration,
  nonce: row.nonce,
})

const decodePermit2Allowance = (input: string): UniversalRouterReviewAction => {
  const decoded = safeDecode(() =>
    coder.decode(['address', 'uint160', 'uint48', 'uint48', 'address', 'uint256', 'bytes'], input)
  )
  const token = addressWord(decoded, 0)
  const amount = amountWord(decoded, 1)
  const expiration = amountWord(decoded, 2)
  const nonce = amountWord(decoded, 3)
  const spender = addressWord(decoded, 4)
  const sigDeadline = amountWord(decoded, 5)
  if (!token || amount === null || expiration === null || nonce === null || !spender || sigDeadline === null) {
    return unrecognized
  }
  return {
    kind: 'permit2Allowance',
    token: normalize(token),
    spender: literalAddress(spender),
    allowance: allowanceOf(amount),
    expiration,
    nonce,
    sigDeadline,
  }
}

const decodePermit2AllowanceBatch = (input: string): UniversalRouterReviewAction => {
  const decoded = safeDecode(() =>
    coder.decode([`tuple(${PERMIT_DETAILS}[] details, address spender, uint256 sigDeadline)`, 'bytes'], input)
  )
  const permit = decoded?.[0] as unknown as
    | { details: UniversalRouterPermitDetails[]; spender: string; sigDeadline: bigint }
    | undefined
  if (!permit || !Array.isArray(permit.details) || typeof permit.spender !== 'string') return unrecognized
  const details = permit.details.map(row =>
    permitDetailsOf(row as unknown as { token: string; amount: bigint; expiration: bigint; nonce: bigint })
  )
  return {
    kind: 'permit2AllowanceBatch',
    spender: literalAddress(permit.spender),
    sigDeadline: permit.sigDeadline,
    details,
  }
}

const decodeAcrossDeposit = (input: string): UniversalRouterReviewAction => {
  const decoded = decodeLayout(input, ACROSS_DEPOSIT) as {
    depositor: string
    recipient: string
    inputToken: string
    outputToken: string
    inputAmount: bigint
    outputAmount: bigint
    destinationChainId: bigint
    useNative: boolean
  } | null
  if (!decoded) return unrecognized
  return {
    kind: 'acrossDeposit',
    depositor: normalize(decoded.depositor),
    recipient: normalize(decoded.recipient),
    inputToken: normalize(decoded.inputToken),
    outputToken: normalize(decoded.outputToken),
    inputAmount: classifySpecifiedAmount(decoded.inputAmount, 'v2'),
    outputAmount: decoded.outputAmount,
    destinationChainId: decoded.destinationChainId,
    useNative: decoded.useNative,
  }
}

const decodeResolve = (input: string): UniversalRouterReviewAction => {
  const decoded = safeDecode(() => coder.decode(['address', 'bytes'], input))
  const resolver = addressWord(decoded, 0)
  if (!resolver) return unrecognized
  return { kind: 'resolve', resolver: normalize(resolver) }
}

const decodeV4Payment = (action: number, payload: string, actionIndex: number): UniversalRouterV4Payment | null => {
  if (action === V4Action.SETTLE_ALL || action === V4Action.TAKE_ALL) {
    const decoded = readStatic(payload, ['address', 'uint256'])
    const token = addressWord(decoded, 0)
    const amount = amountWord(decoded, 1)
    if (!token || amount === null) return null
    // Both ALL actions pay from/to msgSender. Extra calldata does not change the layout.
    return action === V4Action.SETTLE_ALL
      ? { kind: 'settleAll', actionIndex, token: normalize(token), payer: 'user', amountMaximum: amount }
      : {
          kind: 'takeAll',
          actionIndex,
          token: normalize(token),
          recipient: { kind: 'msgSender' },
          amountMinimum: amount,
        }
  }
  if (action === V4Action.SETTLE) {
    const decoded = readStatic(payload, ['address', 'uint256', 'bool'])
    const token = addressWord(decoded, 0)
    const amount = amountWord(decoded, 1)
    const payerIsUser = word(decoded, 2)
    if (!token || amount === null || typeof payerIsUser !== 'boolean') return null
    return {
      kind: 'settle',
      actionIndex,
      token: normalize(token),
      payer: payerIsUser ? 'user' : 'router',
      amount: classifySpecifiedAmount(amount, 'v4'),
    }
  }
  if (action !== V4Action.TAKE && action !== V4Action.TAKE_PORTION) return null
  const decoded = readStatic(payload, ['address', 'address', 'uint256'])
  const token = addressWord(decoded, 0)
  const recipient = addressWord(decoded, 1)
  const amount = amountWord(decoded, 2)
  if (!token || !recipient || amount === null) return null
  const payment = { actionIndex, token: normalize(token), recipient: recipientOf(recipient) }
  if (action === V4Action.TAKE_PORTION) return { ...payment, kind: 'takePortion', bips: amount }
  // TAKE maps the open delta and resolved sentinels, but not the contract balance sentinel.
  return {
    ...payment,
    kind: 'take',
    amount: amount === CONTRACT_BALANCE_SENTINEL ? literalAmount(amount) : classifySpecifiedAmount(amount, 'v4'),
  }
}

const v4SwapAction = (action: number): ((params: string) => SwapEntry | null) | null => {
  if (action === V4Action.SWAP_EXACT_IN_SINGLE) return decodeV4ExactInSingle
  if (action === V4Action.SWAP_EXACT_IN) return decodeV4ExactIn
  if (action === V4Action.SWAP_EXACT_OUT_SINGLE) return decodeV4ExactOutSingle
  if (action === V4Action.SWAP_EXACT_OUT) return decodeV4ExactOut
  return null
}

type V4Plan = { swap: SwapEntry; payments: UniversalRouterV4Payment[] }

/** One swap, and every action decoded. A second swap or an unread action makes the plan incomplete. */
const readV4Plan = (actionBytes: Uint8Array, params: readonly string[]): V4Plan | null => {
  const payments: UniversalRouterV4Payment[] = []
  let swap: SwapEntry | null = null
  for (let index = 0; index < actionBytes.length; index++) {
    const action = actionBytes[index]
    const payload = params[index]
    const readSwap = v4SwapAction(action)
    if (readSwap) {
      const entry = readSwap(payload)
      if (!entry || swap) return null
      swap = entry
      continue
    }
    const payment = decodeV4Payment(action, payload, index)
    if (!payment) return null
    payments.push(payment)
  }
  return swap ? { swap, payments } : null
}

const sameRecipient = (left: UniversalRouterRecipient, right: UniversalRouterRecipient): boolean => {
  if (left.kind === 'address' && right.kind === 'address') return left.address === right.address
  return left.kind === right.kind
}

/** A settle for another currency does not say who funds this swap. */
const payerFor = (payments: UniversalRouterV4Payment[], token: string): 'user' | 'router' | 'unspecified' => {
  const matched = payments
    .filter(payment => payment.kind === 'settle' || payment.kind === 'settleAll')
    .filter(payment => payment.token === token)
  const first = matched[0]
  if (!first || matched.some(payment => payment.payer !== first.payer)) return 'unspecified'
  return first.payer
}

/** Report a single output recipient only when all potentially nonzero takes agree. */
const recipientFor = (payments: UniversalRouterV4Payment[], token: string): UniversalRouterRecipient => {
  const takes = payments
    .filter(payment => payment.kind === 'take' || payment.kind === 'takeAll' || payment.kind === 'takePortion')
    .filter(payment => payment.token === token)
  const fullTake = takes.find(take => take.kind !== 'takePortion')
  if (
    !fullTake ||
    takes.some(
      take => (take.kind !== 'takePortion' || take.bips !== 0n) && !sameRecipient(take.recipient, fullTake.recipient)
    )
  ) {
    return { kind: 'unspecified' }
  }
  return fullTake.recipient
}

const reviewedV4Swap = (plan: V4Plan): UniversalRouterReviewedSwap => ({
  protocol: 'v4',
  fromToken: plan.swap.fromToken,
  toToken: plan.swap.toToken,
  amountIn: plan.swap.isExactOut
    ? literalAmount(plan.swap.amountIn)
    : classifySpecifiedAmount(plan.swap.amountIn, 'v4'),
  amountOutMin: plan.swap.isExactOut
    ? classifySpecifiedAmount(plan.swap.amountOutMin, 'v4')
    : literalAmount(plan.swap.amountOutMin),
  isExactOut: plan.swap.isExactOut,
  recipient: recipientFor(plan.payments, plan.swap.toToken),
  payer: payerFor(plan.payments, plan.swap.fromToken),
  v4Payments: plan.payments,
})

const decodeV4Review = (input: string): UniversalRouterReviewAction => {
  const outer = safeDecode(() => coder.decode(['bytes', 'bytes[]'], input))
  if (!outer) return unrecognized
  const [actions, params] = outer as unknown as [string, string[]]
  const actionBytes = getBytes(actions)
  if (actionBytes.length !== params.length) return unrecognized
  const plan = readV4Plan(actionBytes, params)
  if (!plan) return unrecognized
  return { kind: 'swap', swap: reviewedV4Swap(plan) }
}

const reviewCommands = (
  commands: Uint8Array,
  inputs: readonly string[],
  depth: number,
  options: UniversalRouterReviewOptions
): UniversalRouterReviewCommand[] =>
  Array.from(commands, (command, index) => {
    const opcode = commandOpcode(command, options.commandTypeMask)
    return {
      opcode: opcode ?? command & COMMAND_TYPE_MASK,
      allowRevert: (command & ALLOW_REVERT_FLAG) !== 0,
      action:
        opcode === null
          ? unrecognized
          : (safeDecode(() => decodeReviewAction(opcode, inputs[index], depth, options)) ?? unrecognized),
    }
  })

const decodeSubPlan = (
  input: string,
  depth: number,
  options: UniversalRouterReviewOptions
): UniversalRouterReviewAction => {
  if (depth >= MAX_REVIEW_DEPTH) return unrecognized
  const decoded = safeDecode(() => coder.decode(['bytes', 'bytes[]'], input))
  if (!decoded) return unrecognized
  const [commandsHex, nestedInputs] = decoded as unknown as [string, string[]]
  const commands = getBytes(commandsHex)
  if (commands.length !== nestedInputs.length) return unrecognized
  return { kind: 'subPlan', commands: reviewCommands(commands, nestedInputs, depth + 1, options) }
}

const reviewDecoders: Partial<
  Record<number, (input: string, depth: number, options: UniversalRouterReviewOptions) => UniversalRouterReviewAction>
> = {
  [URCommand.V3_SWAP_EXACT_IN]: input => decodeClassicSwapReview(input, 'v3', false),
  [URCommand.V3_SWAP_EXACT_OUT]: input => decodeClassicSwapReview(input, 'v3', true),
  [URCommand.V2_SWAP_EXACT_IN]: input => decodeClassicSwapReview(input, 'v2', false),
  [URCommand.V2_SWAP_EXACT_OUT]: input => decodeClassicSwapReview(input, 'v2', true),
  [URCommand.PERMIT2_TRANSFER_FROM]: decodePermit2Transfer,
  [URCommand.PERMIT2_PERMIT_BATCH]: decodePermit2AllowanceBatch,
  [URCommand.SWEEP]: input => decodeSweepOrUnwrap(input, 'sweep'),
  [URCommand.TRANSFER]: decodeTransfer,
  [URCommand.PAY_PORTION]: input => decodePayPortion(input, false),
  [URCommand.PAY_PORTION_FULL_PRECISION]: input => decodePayPortion(input, true),
  [URCommand.PERMIT2_PERMIT]: decodePermit2Allowance,
  [URCommand.WRAP_ETH]: input => decodeWrapOrUnwrapExact(input, 'wrap'),
  [URCommand.UNWRAP_WETH]: input => decodeSweepOrUnwrap(input, 'unwrap'),
  [URCommand.PERMIT2_TRANSFER_FROM_BATCH]: (input, _depth, options) => decodePermit2Batch(input, options),
  [URCommand.UNWRAP_WETH_EXACT]: input => decodeWrapOrUnwrapExact(input, 'unwrapExact'),
  [URCommand.V4_SWAP]: decodeV4Review,
  [URCommand.RESOLVE]: decodeResolve,
  [URCommand.EXECUTE_SUB_PLAN]: decodeSubPlan,
  [URCommand.ACROSS_V4_DEPOSIT_V3]: decodeAcrossDeposit,
}

const decodeReviewAction = (
  opcode: number,
  input: string,
  depth: number,
  options: UniversalRouterReviewOptions
): UniversalRouterReviewAction => reviewDecoders[opcode]?.(input, depth, options) ?? unrecognized

/**
 * Reads the commands submitted to Universal Router execute, in order.
 * Amount fields distinguish literal values from router-balance, resolved, and
 * open-delta sentinels. Commands this decoder cannot interpret stay visible.
 * Omit the mask when the target implementation is unknown; bit 6 commands then
 * remain unrecognized, including commands inside a sub-plan. Permit2 batches
 * with ambiguous recipient or amount sentinels also require verified mapping
 * semantics, which the extended command mask alone does not establish.
 */
export const decodeUniversalRouterReview = (
  calldata: string,
  maskOrOptions?: UniversalRouterCommandTypeMask | UniversalRouterReviewOptions
): UniversalRouterReview | null => {
  if (!calldata?.startsWith('0x') || calldata.length < 10) return null
  if (!executeSelectors.has(calldata.slice(0, 10).toLowerCase())) return null

  const execute = safeDecode(() => {
    const parsed = urInterface.parseTransaction({ data: calldata })
    if (!parsed) return null
    const commands = getBytes(parsed.args[0])
    const inputs: readonly string[] = parsed.args[1]
    if (commands.length !== inputs.length) return null
    return { commands, inputs }
  })
  if (!execute) return { kind: 'invalid' }

  const options = typeof maskOrOptions === 'number' ? { commandTypeMask: maskOrOptions } : (maskOrOptions ?? {})
  return { kind: 'decoded', commands: reviewCommands(execute.commands, execute.inputs, 0, options) }
}
