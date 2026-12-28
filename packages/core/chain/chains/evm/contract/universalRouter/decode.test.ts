import { AbiCoder, Interface } from 'ethers'
import { describe, expect, it } from 'vitest'

import { decodeUniversalRouterExecute, decodeUniversalRouterReview } from './decode'
import {
  COMMAND_TYPE_MASK,
  CONTRACT_BALANCE_SENTINEL,
  LEGACY_COMMAND_TYPE_MASK,
  NATIVE_TOKEN_ADDRESS,
  UNIVERSAL_ROUTER_ADDRESS_THIS,
  UNIVERSAL_ROUTER_MSG_SENDER,
  URCommand,
  USE_RESOLVED_AMOUNT_SENTINEL,
  V4Action,
} from './opcodes'

const coder = AbiCoder.defaultAbiCoder()
const urInterface = new Interface(['function execute(bytes commands, bytes[] inputs, uint256 deadline)'])

const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
const DAI = '0x6B175474E89094C44Da98b954EedeAC495271d0F'
const RECIPIENT = '0x1111111111111111111111111111111111111111'

const commandsFor = (...opcodes: number[]): string =>
  '0x' + opcodes.map(op => op.toString(16).padStart(2, '0')).join('')

const encodeV2Input = (args: {
  recipient: string
  amountIn: bigint
  amountOutMin: bigint
  path: string[]
  payerIsUser: boolean
}) =>
  coder.encode(
    ['address', 'uint256', 'uint256', 'address[]', 'bool'],
    [args.recipient, args.amountIn, args.amountOutMin, args.path, args.payerIsUser]
  )

const encodeV3Input = (args: {
  recipient: string
  amountIn: bigint
  amountOutMin: bigint
  path: string
  payerIsUser: boolean
}) =>
  coder.encode(
    ['address', 'uint256', 'uint256', 'bytes', 'bool'],
    [args.recipient, args.amountIn, args.amountOutMin, args.path, args.payerIsUser]
  )

const encodeV3Path = (tokens: string[], fees: number[]): string => {
  if (tokens.length !== fees.length + 1) {
    throw new Error('fees must have length tokens.length - 1')
  }
  const parts: string[] = []
  for (let i = 0; i < fees.length; i++) {
    parts.push(tokens[i].toLowerCase().replace(/^0x/, ''))
    parts.push(fees[i].toString(16).padStart(6, '0'))
  }
  parts.push(tokens[tokens.length - 1].toLowerCase().replace(/^0x/, ''))
  return '0x' + parts.join('')
}

const encodeWrapEthInput = (amount: bigint) => coder.encode(['address', 'uint256'], [RECIPIENT, amount])

const V4_POOL_KEY = {
  currency0: DAI,
  currency1: USDC,
  fee: 500,
  tickSpacing: 10,
  hooks: NATIVE_TOKEN_ADDRESS,
}

const encodeV4ExactInSingle = (amountIn: bigint, amountOutMinimum: bigint) =>
  coder.encode(
    [
      'tuple(tuple(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, bytes hookData)',
    ],
    [{ poolKey: V4_POOL_KEY, zeroForOne: true, amountIn, amountOutMinimum, hookData: '0x' }]
  )

const encodeV4Plan = (actions: number[], params: string[]) =>
  coder.encode(
    ['bytes', 'bytes[]'],
    ['0x' + actions.map(action => action.toString(16).padStart(2, '0')).join(''), params]
  )

const reviewV4 = (actions: number[], params: string[]) =>
  decodeUniversalRouterReview(buildExecuteCalldata(commandsFor(URCommand.V4_SWAP), [encodeV4Plan(actions, params)]))

const buildExecuteCalldata = (commands: string, inputs: string[], deadline = 0n): string =>
  urInterface.encodeFunctionData('execute', [commands, inputs, deadline])

describe('decodeUniversalRouterExecute', () => {
  it('returns null for non-UR calldata', () => {
    const transferIface = new Interface(['function transfer(address,uint256)'])
    const calldata = transferIface.encodeFunctionData('transfer', [RECIPIENT, 1n])
    expect(decodeUniversalRouterExecute(calldata)).toBeNull()
  })

  it('returns null for malformed calldata', () => {
    expect(decodeUniversalRouterExecute('0x')).toBeNull()
    expect(decodeUniversalRouterExecute('')).toBeNull()
    expect(decodeUniversalRouterExecute('0xdeadbeef')).toBeNull()
  })

  it('decodes a V2 exact-in swap (USDC → DAI)', () => {
    const input = encodeV2Input({
      recipient: RECIPIENT,
      amountIn: 1_000_000n,
      amountOutMin: 990_000_000_000_000_000n,
      path: [USDC, DAI],
      payerIsUser: true,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V2_SWAP_EXACT_IN), [input])

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent).toEqual({
      fromToken: USDC.toLowerCase(),
      toToken: DAI.toLowerCase(),
      amountIn: 1_000_000n,
      amountOutMin: 990_000_000_000_000_000n,
      isExactOut: false,
    })
  })

  it('decodes a V2 exact-out swap (reports amountInMax as amountIn)', () => {
    const input = encodeV2Input({
      recipient: RECIPIENT,
      amountIn: 5n * 10n ** 18n, // amountOut for exact-out
      amountOutMin: 2_000_000n, // amountInMax for exact-out
      path: [USDC, DAI],
      payerIsUser: true,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V2_SWAP_EXACT_OUT), [input])

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent).toEqual({
      fromToken: USDC.toLowerCase(),
      toToken: DAI.toLowerCase(),
      amountIn: 2_000_000n,
      amountOutMin: 5n * 10n ** 18n,
      isExactOut: true,
    })
  })

  it('decodes a V3 exact-in multi-hop swap (USDC → WETH → DAI)', () => {
    const path = encodeV3Path([USDC, WETH, DAI], [500, 3000])
    const input = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 2_000_000n,
      amountOutMin: 1_900_000_000_000_000_000n,
      path,
      payerIsUser: true,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V3_SWAP_EXACT_IN), [input])

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent).toEqual({
      fromToken: USDC.toLowerCase(),
      toToken: DAI.toLowerCase(),
      amountIn: 2_000_000n,
      amountOutMin: 1_900_000_000_000_000_000n,
      isExactOut: false,
    })
  })

  it('decodes a V3 exact-out swap (path is reversed in v3 exact-out)', () => {
    // For V3 exact-out the path is tokenOut → tokenIn in the calldata; the
    // decoder should flip this for the user-facing intent.
    const reversedPath = encodeV3Path([DAI, USDC], [500])
    const input = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 1_000_000_000_000_000_000n, // amountOut for exact-out
      amountOutMin: 2_000_000n, // amountInMax for exact-out
      path: reversedPath,
      payerIsUser: true,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V3_SWAP_EXACT_OUT), [input])

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent).toEqual({
      fromToken: USDC.toLowerCase(),
      toToken: DAI.toLowerCase(),
      amountIn: 2_000_000n,
      amountOutMin: 1_000_000_000_000_000_000n,
      isExactOut: true,
    })
  })

  it('maps WRAP_ETH + V3 swap to native ETH as input', () => {
    const wrapInput = encodeWrapEthInput(10n ** 18n)
    const swapInput = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 10n ** 18n,
      amountOutMin: 2_000_000_000n,
      path: encodeV3Path([WETH, USDC], [500]),
      payerIsUser: false,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.WRAP_ETH, URCommand.V3_SWAP_EXACT_IN), [
      wrapInput,
      swapInput,
    ])

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent?.fromToken).toBe(NATIVE_TOKEN_ADDRESS)
    expect(intent?.toToken).toBe(USDC.toLowerCase())
    expect(intent?.amountIn).toBe(10n ** 18n)
  })

  it('substitutes WRAP_ETH amount when swap uses CONTRACT_BALANCE sentinel', () => {
    const wrapInput = encodeWrapEthInput(5n * 10n ** 18n)
    const swapInput = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: CONTRACT_BALANCE_SENTINEL,
      amountOutMin: 1n,
      path: encodeV3Path([WETH, USDC], [500]),
      payerIsUser: false,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.WRAP_ETH, URCommand.V3_SWAP_EXACT_IN), [
      wrapInput,
      swapInput,
    ])

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent?.amountIn).toBe(5n * 10n ** 18n)
  })

  it('ignores UNWRAP_WETH leftover refund after WRAP_ETH + exact-out swap', () => {
    // Real-world shape: user swaps native ETH → USDC exact-out. UR wraps the
    // max input, runs V3_EXACT_OUT (path reversed: USDC → WETH in calldata),
    // then UNWRAP_WETH refunds the unused WETH. Output is USDC, not native.
    const wrapInput = encodeWrapEthInput(2n * 10n ** 18n) // max 2 ETH
    const swapInput = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 5_000_000n, // amountOut = 5 USDC
      amountOutMin: 2n * 10n ** 18n, // amountInMax = 2 WETH
      path: encodeV3Path([USDC, WETH], [500]), // exact-out path is reversed
      payerIsUser: false,
    })
    const unwrapInput = coder.encode(
      ['address', 'uint256'],
      [RECIPIENT, 0n] // refund whatever's left
    )
    const calldata = buildExecuteCalldata(
      commandsFor(URCommand.WRAP_ETH, URCommand.V3_SWAP_EXACT_OUT, URCommand.UNWRAP_WETH),
      [wrapInput, swapInput, unwrapInput]
    )

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent?.fromToken).toBe(NATIVE_TOKEN_ADDRESS)
    expect(intent?.toToken).toBe(USDC.toLowerCase())
    // WRAP_ETH amount (2 ETH) wins over the first-leg amountInMax.
    expect(intent?.amountIn).toBe(2n * 10n ** 18n)
    expect(intent?.amountOutMin).toBe(5_000_000n)
    expect(intent?.isExactOut).toBe(true)
  })

  it('prefers WRAP_ETH amount over first-leg amountInMax for multi-hop exact-out', () => {
    // Multi-hop exact-out: WRAP_ETH is the total user input; each V3 leg has
    // its own amountInMax for that leg only. Aggregating the first leg's
    // amountInMax would under-report the user's real spend.
    const wrapAmount = 5n * 10n ** 18n // user sends 5 ETH total
    const wrapInput = encodeWrapEthInput(wrapAmount)
    const leg1 = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 1_000_000n,
      amountOutMin: 3n * 10n ** 18n, // leg-1 amountInMax: 3 WETH
      path: encodeV3Path([USDC, WETH], [500]),
      payerIsUser: false,
    })
    const leg2 = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 2_000_000n,
      amountOutMin: 2n * 10n ** 18n, // leg-2 amountInMax: 2 WETH
      path: encodeV3Path([DAI, WETH], [3000]),
      payerIsUser: false,
    })
    const unwrapInput = coder.encode(['address', 'uint256'], [RECIPIENT, 0n])
    const calldata = buildExecuteCalldata(
      commandsFor(URCommand.WRAP_ETH, URCommand.V3_SWAP_EXACT_OUT, URCommand.V3_SWAP_EXACT_OUT, URCommand.UNWRAP_WETH),
      [wrapInput, leg1, leg2, unwrapInput]
    )

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent?.fromToken).toBe(NATIVE_TOKEN_ADDRESS)
    // Last leg's toToken is DAI (path reversed: DAI ← WETH), so the final
    // aggregate output is DAI, not the WETH that UNWRAP_WETH refunds.
    expect(intent?.toToken).toBe(DAI.toLowerCase())
    expect(intent?.amountIn).toBe(wrapAmount)
  })

  it('maps V3 swap + UNWRAP_WETH to native ETH as output', () => {
    const swapInput = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 2_000_000n,
      amountOutMin: 10n ** 17n,
      path: encodeV3Path([USDC, WETH], [500]),
      payerIsUser: true,
    })
    const unwrapInput = coder.encode(['address', 'uint256'], [RECIPIENT, 10n ** 17n])
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V3_SWAP_EXACT_IN, URCommand.UNWRAP_WETH), [
      swapInput,
      unwrapInput,
    ])

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent?.fromToken).toBe(USDC.toLowerCase())
    expect(intent?.toToken).toBe(NATIVE_TOKEN_ADDRESS)
  })

  it('ignores the allow-revert flag bit on command bytes', () => {
    const withRevertFlag = 0x80 | URCommand.V2_SWAP_EXACT_IN
    const input = encodeV2Input({
      recipient: RECIPIENT,
      amountIn: 100n,
      amountOutMin: 90n,
      path: [USDC, DAI],
      payerIsUser: true,
    })
    const calldata = buildExecuteCalldata(commandsFor(withRevertFlag), [input])
    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent?.fromToken).toBe(USDC.toLowerCase())
    expect(intent?.toToken).toBe(DAI.toLowerCase())
  })

  it('decodes a V4 single-pool swap', () => {
    const poolKey = {
      currency0: DAI,
      currency1: USDC,
      fee: 500,
      tickSpacing: 10,
      hooks: '0x0000000000000000000000000000000000000000',
    }
    const exactInSingleParams = coder.encode(
      [
        'tuple(tuple(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, bytes hookData)',
      ],
      [
        {
          poolKey,
          zeroForOne: true, // spending currency0 = DAI
          amountIn: 10n ** 18n,
          amountOutMinimum: 900_000n,
          hookData: '0x',
        },
      ]
    )
    const actions = '0x' + V4Action.SWAP_EXACT_IN_SINGLE.toString(16).padStart(2, '0')
    const v4Input = coder.encode(['bytes', 'bytes[]'], [actions, [exactInSingleParams]])
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V4_SWAP), [v4Input])

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent).toEqual({
      fromToken: DAI.toLowerCase(),
      toToken: USDC.toLowerCase(),
      amountIn: 10n ** 18n,
      amountOutMin: 900_000n,
      isExactOut: false,
    })
  })

  it('decodes a V4 exact-out single-pool swap (zeroForOne=false)', () => {
    const poolKey = {
      currency0: DAI,
      currency1: USDC,
      fee: 500,
      tickSpacing: 10,
      hooks: '0x0000000000000000000000000000000000000000',
    }
    const params = coder.encode(
      [
        'tuple(tuple(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 amountOut, uint128 amountInMaximum, bytes hookData)',
      ],
      [
        {
          poolKey,
          zeroForOne: false, // spending currency1 = USDC
          amountOut: 10n ** 18n,
          amountInMaximum: 1_100_000n,
          hookData: '0x',
        },
      ]
    )
    const actions = '0x' + V4Action.SWAP_EXACT_OUT_SINGLE.toString(16).padStart(2, '0')
    const v4Input = coder.encode(['bytes', 'bytes[]'], [actions, [params]])
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V4_SWAP), [v4Input])

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent).toEqual({
      fromToken: USDC.toLowerCase(),
      toToken: DAI.toLowerCase(),
      amountIn: 1_100_000n,
      amountOutMin: 10n ** 18n,
      isExactOut: true,
    })
  })

  it('sums amountIn and amountOutMin across split V3 exact-in legs', () => {
    // Uniswap splits a single pair trade across several pools. Each leg is
    // its own swap command but they share fromToken/toToken. Reporting only
    // the first leg's amounts would dramatically under-count the trade.
    const legA = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 600_000n,
      amountOutMin: 590_000_000_000_000_000n,
      path: encodeV3Path([USDC, DAI], [500]),
      payerIsUser: true,
    })
    const legB = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 400_000n,
      amountOutMin: 395_000_000_000_000_000n,
      path: encodeV3Path([USDC, DAI], [3000]),
      payerIsUser: true,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V3_SWAP_EXACT_IN, URCommand.V3_SWAP_EXACT_IN), [
      legA,
      legB,
    ])

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent?.fromToken).toBe(USDC.toLowerCase())
    expect(intent?.toToken).toBe(DAI.toLowerCase())
    expect(intent?.amountIn).toBe(1_000_000n)
    expect(intent?.amountOutMin).toBe(985_000_000_000_000_000n)
  })

  it('sums split V3 exact-out legs under WRAP_ETH + UNWRAP_WETH refund', () => {
    // Mirrors the real BNB → BUSD case: WRAP_ETH for the full input, three
    // V3_EXACT_OUT legs splitting the buy across pools, then UNWRAP_WETH to
    // refund any leftover wrapped balance. The aggregate intent is native →
    // ERC20 with the full target amount summed across legs.
    const wrapAmount = 2_150_000_000_000_000n
    const wrapInput = encodeWrapEthInput(wrapAmount)
    const mkLeg = (amountOut: bigint, amountInMax: bigint) =>
      encodeV3Input({
        recipient: RECIPIENT,
        amountIn: amountOut,
        amountOutMin: amountInMax,
        path: encodeV3Path([USDC, WETH], [500]),
        payerIsUser: false,
      })
    const unwrapInput = coder.encode(['address', 'uint256'], [RECIPIENT, 0n])
    const calldata = buildExecuteCalldata(
      commandsFor(
        URCommand.WRAP_ETH,
        URCommand.V3_SWAP_EXACT_OUT,
        URCommand.V3_SWAP_EXACT_OUT,
        URCommand.V3_SWAP_EXACT_OUT,
        URCommand.UNWRAP_WETH
      ),
      [
        wrapInput,
        mkLeg(500_000n, 800_000_000_000_000n),
        mkLeg(400_000n, 700_000_000_000_000n),
        mkLeg(300_000n, 600_000_000_000_000n),
        unwrapInput,
      ]
    )

    const intent = decodeUniversalRouterExecute(calldata)
    expect(intent?.fromToken).toBe(NATIVE_TOKEN_ADDRESS)
    expect(intent?.toToken).toBe(USDC.toLowerCase())
    // WRAP_ETH wins for amountIn (full authorized input).
    expect(intent?.amountIn).toBe(wrapAmount)
    // amountOutMin is the sum of the three legs' amountOut values.
    expect(intent?.amountOutMin).toBe(1_200_000n)
    expect(intent?.isExactOut).toBe(true)
  })

  it('returns null when execute carries only unsupported commands', () => {
    // 0x02 = PERMIT2_TRANSFER_FROM — we don't decode it and there's no swap.
    const permitInput = coder.encode(['address', 'address', 'uint160'], [USDC, RECIPIENT, 1n])
    const calldata = buildExecuteCalldata('0x02', [permitInput])
    expect(decodeUniversalRouterExecute(calldata)).toBeNull()
  })

  it.each([0x40, 0xc0])('requires a verified mask for ambiguous command %s', command => {
    const input = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 40n,
      amountOutMin: 25n,
      path: encodeV3Path([USDC, DAI], [500]),
      payerIsUser: true,
    })
    const calldata = buildExecuteCalldata(commandsFor(command), [input])
    expect(decodeUniversalRouterExecute(calldata)).toBeNull()
    expect(decodeUniversalRouterExecute(calldata, COMMAND_TYPE_MASK)).toBeNull()
    expect(decodeUniversalRouterExecute(calldata, LEGACY_COMMAND_TYPE_MASK)).toMatchObject({
      fromToken: USDC.toLowerCase(),
      toToken: DAI.toLowerCase(),
      amountIn: 40n,
      amountOutMin: 25n,
    })
    expect(decodeUniversalRouterReview(calldata, LEGACY_COMMAND_TYPE_MASK)).toMatchObject({
      commands: [
        {
          opcode: URCommand.V3_SWAP_EXACT_IN,
          allowRevert: (command & 0x80) !== 0,
          action: { kind: 'swap', swap: { amountIn: { kind: 'literal', value: 40n } } },
        },
      ],
    })
    const mixed = buildExecuteCalldata(commandsFor(URCommand.V3_SWAP_EXACT_IN, command), [input, input])
    expect(decodeUniversalRouterExecute(mixed)).toBeNull()
    const subPlan = coder.encode(['bytes', 'bytes[]'], [commandsFor(command), [input]])
    const nested = buildExecuteCalldata(commandsFor(URCommand.EXECUTE_SUB_PLAN), [subPlan])
    expect(decodeUniversalRouterReview(nested)).toMatchObject({
      commands: [{ action: { kind: 'subPlan', commands: [{ action: { kind: 'unrecognized' } }] } }],
    })
    expect(decodeUniversalRouterReview(nested, LEGACY_COMMAND_TYPE_MASK)).toMatchObject({
      commands: [
        { action: { kind: 'subPlan', commands: [{ opcode: URCommand.V3_SWAP_EXACT_IN, action: { kind: 'swap' } }] } },
      ],
    })
  })

  it('does not publish a resolved sentinel as the swap size', () => {
    const input = encodeV2Input({
      recipient: RECIPIENT,
      amountIn: USE_RESOLVED_AMOUNT_SENTINEL,
      amountOutMin: 25n,
      path: [USDC, DAI],
      payerIsUser: true,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V2_SWAP_EXACT_IN), [input])
    expect(decodeUniversalRouterExecute(calldata)).toBeNull()
  })

  it('does not publish a resolved leg summed with a literal leg', () => {
    const resolved = encodeV2Input({
      recipient: RECIPIENT,
      amountIn: USE_RESOLVED_AMOUNT_SENTINEL,
      amountOutMin: 1n,
      path: [USDC, DAI],
      payerIsUser: true,
    })
    const literalLeg = encodeV2Input({
      recipient: RECIPIENT,
      amountIn: 40n,
      amountOutMin: 25n,
      path: [USDC, DAI],
      payerIsUser: true,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V2_SWAP_EXACT_IN, URCommand.V2_SWAP_EXACT_IN), [
      resolved,
      literalLeg,
    ])
    expect(decodeUniversalRouterExecute(calldata)).toBeNull()
  })

  it('does not publish a resolved swap when WRAP_ETH is the contract-balance sentinel', () => {
    const wrap = encodeWrapEthInput(CONTRACT_BALANCE_SENTINEL)
    const swap = encodeV2Input({
      recipient: RECIPIENT,
      amountIn: USE_RESOLVED_AMOUNT_SENTINEL,
      amountOutMin: 25n,
      path: [WETH, DAI],
      payerIsUser: false,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.WRAP_ETH, URCommand.V2_SWAP_EXACT_IN), [wrap, swap])
    expect(decodeUniversalRouterExecute(calldata)).toBeNull()
  })

  it('uses a literal WRAP_ETH amount when the swap input is resolved', () => {
    const wrapAmount = 2n
    const swap = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: USE_RESOLVED_AMOUNT_SENTINEL,
      amountOutMin: 25n,
      path: encodeV3Path([WETH, DAI], [500]),
      payerIsUser: false,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.WRAP_ETH, URCommand.V3_SWAP_EXACT_IN), [
      encodeWrapEthInput(wrapAmount),
      swap,
    ])
    expect(decodeUniversalRouterExecute(calldata)).toEqual({
      fromToken: NATIVE_TOKEN_ADDRESS,
      toToken: DAI.toLowerCase(),
      amountIn: wrapAmount,
      amountOutMin: 25n,
      isExactOut: false,
    })
  })

  it('does not publish a resolved WRAP_ETH amount as the swap size', () => {
    const swap = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 40n,
      amountOutMin: 25n,
      path: encodeV3Path([WETH, DAI], [500]),
      payerIsUser: false,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.WRAP_ETH, URCommand.V3_SWAP_EXACT_IN), [
      encodeWrapEthInput(USE_RESOLVED_AMOUNT_SENTINEL),
      swap,
    ])
    expect(decodeUniversalRouterExecute(calldata)).toBeNull()
  })

  it('does not publish a resolved WRAP_ETH amount as an exact-out input cap', () => {
    const swap = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 25n,
      amountOutMin: 40n,
      path: encodeV3Path([DAI, WETH], [500]),
      payerIsUser: false,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.WRAP_ETH, URCommand.V3_SWAP_EXACT_OUT), [
      encodeWrapEthInput(USE_RESOLVED_AMOUNT_SENTINEL),
      swap,
    ])
    expect(decodeUniversalRouterExecute(calldata)).toBeNull()
  })

  it('uses a literal WRAP_ETH amount as the exact-out input cap', () => {
    const wrapAmount = 40n
    const swap = encodeV3Input({
      recipient: RECIPIENT,
      amountIn: 25n,
      amountOutMin: 7n,
      path: encodeV3Path([DAI, WETH], [500]),
      payerIsUser: false,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.WRAP_ETH, URCommand.V3_SWAP_EXACT_OUT), [
      encodeWrapEthInput(wrapAmount),
      swap,
    ])
    expect(decodeUniversalRouterExecute(calldata)).toEqual({
      fromToken: NATIVE_TOKEN_ADDRESS,
      toToken: DAI.toLowerCase(),
      amountIn: wrapAmount,
      amountOutMin: 25n,
      isExactOut: true,
    })
  })

  it('reads a V4 multi-hop swap that includes per-hop price limits', () => {
    const pathKey = {
      intermediateCurrency: USDC,
      fee: 500,
      tickSpacing: 10,
      hooks: NATIVE_TOKEN_ADDRESS,
      hookData: '0x',
    }
    const params = coder.encode(
      [
        'tuple(address currencyIn, tuple(address intermediateCurrency, uint24 fee, int24 tickSpacing, address hooks, bytes hookData)[] path, uint256[] minHopPriceX36, uint128 amountIn, uint128 amountOutMinimum)',
      ],
      [{ currencyIn: DAI, path: [pathKey], minHopPriceX36: [0n], amountIn: 9n, amountOutMinimum: 8n }]
    )
    const actions = '0x' + V4Action.SWAP_EXACT_IN.toString(16).padStart(2, '0')
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V4_SWAP), [
      coder.encode(['bytes', 'bytes[]'], [actions, [params]]),
    ])
    expect(decodeUniversalRouterExecute(calldata)).toEqual({
      fromToken: DAI.toLowerCase(),
      toToken: USDC.toLowerCase(),
      amountIn: 9n,
      amountOutMin: 8n,
      isExactOut: false,
    })
  })
})

const addressRecipient = (address: string) => ({ kind: 'address' as const, address: address.toLowerCase() })
const literal = (value: bigint) => ({ kind: 'literal' as const, value })

describe('decodeUniversalRouterReview', () => {
  it('shows a router transfer without treating the amount as a user debit', () => {
    const payment = coder.encode(['address', 'address', 'uint256'], [USDC, RECIPIENT, 10_000n]) + '00'.repeat(32)
    const calldata = buildExecuteCalldata(commandsFor(0x05), [payment])
    expect(decodeUniversalRouterReview(calldata)).toEqual({
      kind: 'decoded',
      commands: [
        {
          opcode: 0x05,
          allowRevert: false,
          action: {
            kind: 'payment',
            payment: 'transfer',
            source: 'router',
            token: USDC.toLowerCase(),
            recipient: addressRecipient(RECIPIENT),
            amount: literal(10_000n),
          },
        },
      ],
    })
  })

  it('names recipient sentinels and the contract-balance amount', () => {
    const payment = coder.encode(
      ['address', 'address', 'uint256'],
      [USDC, UNIVERSAL_ROUTER_MSG_SENDER, CONTRACT_BALANCE_SENTINEL]
    )
    const calldata = buildExecuteCalldata(commandsFor(URCommand.TRANSFER), [payment])
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({
      commands: [
        {
          action: {
            recipient: { kind: 'msgSender' },
            amount: { kind: 'contractBalance' },
          },
        },
      ],
    })
    const routerPayment = coder.encode(['address', 'address', 'uint256'], [USDC, UNIVERSAL_ROUTER_ADDRESS_THIS, 1n])
    const routerCall = buildExecuteCalldata(commandsFor(URCommand.TRANSFER), [routerPayment])
    expect(decodeUniversalRouterReview(routerCall)).toMatchObject({
      commands: [{ action: { recipient: { kind: 'router' }, amount: literal(1n) } }],
    })
  })

  it('keeps wrap amounts and unwrap minimums distinct, including duplicates', () => {
    const calldata = buildExecuteCalldata(
      commandsFor(URCommand.WRAP_ETH, URCommand.UNWRAP_WETH, URCommand.UNWRAP_WETH),
      [encodeWrapEthInput(100n), encodeWrapEthInput(50n), encodeWrapEthInput(40n)]
    )
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({
      kind: 'decoded',
      commands: [
        { action: { kind: 'payment', payment: 'wrap', source: 'router', amount: literal(100n) } },
        { action: { kind: 'payment', payment: 'unwrap', source: 'router', amountMinimum: 50n } },
        { action: { kind: 'payment', payment: 'unwrap', source: 'router', amountMinimum: 40n } },
      ],
    })
  })

  it('reports a sweep minimum and a pay-portion in basis points', () => {
    const sweep = coder.encode(['address', 'address', 'uint256'], [USDC, RECIPIENT, 0n])
    const portion = coder.encode(['address', 'address', 'uint256'], [DAI, RECIPIENT, 10_000n])
    const calldata = buildExecuteCalldata(commandsFor(URCommand.SWEEP, URCommand.PAY_PORTION), [sweep, portion])
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({
      commands: [
        { action: { payment: 'sweep', amountMinimum: 0n, source: 'router' } },
        { action: { payment: 'payPortion', bips: 10_000n, source: 'router' } },
      ],
    })
  })

  it('shows a Permit2 pull as the user source, including a resolved amount', () => {
    const pull = coder.encode(['address', 'address', 'uint160'], [USDC, RECIPIENT, USE_RESOLVED_AMOUNT_SENTINEL])
    const calldata = buildExecuteCalldata(commandsFor(URCommand.PERMIT2_TRANSFER_FROM), [pull])
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({
      commands: [
        {
          action: {
            payment: 'permit2Transfer',
            source: 'user',
            token: USDC.toLowerCase(),
            amount: { kind: 'resolved' },
          },
        },
      ],
    })
  })

  it('lists every Permit2 batch pull when recipient and amount semantics are unambiguous', () => {
    const batch = coder.encode(
      ['tuple(address from, address to, uint160 amount, address token)[]'],
      [
        [
          { from: RECIPIENT, to: DAI, amount: 7n, token: USDC },
          { from: RECIPIENT, to: WETH, amount: 8n, token: DAI },
        ],
      ]
    )
    const calldata = buildExecuteCalldata(commandsFor(URCommand.PERMIT2_TRANSFER_FROM_BATCH), [batch])
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({
      commands: [
        {
          action: {
            kind: 'permit2Batch',
            source: 'user',
            transfers: [
              {
                from: RECIPIENT.toLowerCase(),
                token: USDC.toLowerCase(),
                recipient: addressRecipient(DAI),
                amount: literal(7n),
              },
              {
                from: RECIPIENT.toLowerCase(),
                token: DAI.toLowerCase(),
                recipient: addressRecipient(WETH),
                amount: literal(8n),
              },
            ],
          },
        },
      ],
    })
  })

  it.each([UNIVERSAL_ROUTER_MSG_SENDER, UNIVERSAL_ROUTER_ADDRESS_THIS])(
    'requires verified batch mapping for recipient %s',
    recipient => {
      const batch = coder.encode(
        ['tuple(address from, address to, uint160 amount, address token)[]'],
        [[{ from: RECIPIENT, to: recipient, amount: 7n, token: USDC }]]
      )
      const calldata = buildExecuteCalldata(commandsFor(URCommand.PERMIT2_TRANSFER_FROM_BATCH), [batch])
      const expectedLiteral = {
        commands: [
          {
            action: {
              kind: 'permit2Batch',
              transfers: [{ recipient: addressRecipient(recipient), amount: literal(7n) }],
            },
          },
        ],
      }
      const expectedMapped = {
        commands: [
          {
            action: {
              kind: 'permit2Batch',
              transfers: [
                {
                  recipient: { kind: recipient === UNIVERSAL_ROUTER_MSG_SENDER ? 'msgSender' : 'router' },
                  amount: literal(7n),
                },
              ],
            },
          },
        ],
      }
      const expectedUnknown = { commands: [{ action: { kind: 'unrecognized' } }] }
      expect(decodeUniversalRouterReview(calldata, LEGACY_COMMAND_TYPE_MASK)).toMatchObject(expectedLiteral)
      expect(
        decodeUniversalRouterReview(calldata, { commandTypeMask: COMMAND_TYPE_MASK, permit2BatchMapping: 'literal' })
      ).toMatchObject(expectedLiteral)
      expect(
        decodeUniversalRouterReview(calldata, { commandTypeMask: COMMAND_TYPE_MASK, permit2BatchMapping: 'mapped' })
      ).toMatchObject(expectedMapped)
      expect(decodeUniversalRouterReview(calldata, COMMAND_TYPE_MASK)).toMatchObject(expectedUnknown)
      expect(decodeUniversalRouterReview(calldata)).toMatchObject(expectedUnknown)
    }
  )

  it('keeps the resolved-amount word literal on older routers and maps it only with verified batch semantics', () => {
    const batch = coder.encode(
      ['tuple(address from, address to, uint160 amount, address token)[]'],
      [[{ from: RECIPIENT, to: DAI, amount: USE_RESOLVED_AMOUNT_SENTINEL, token: USDC }]]
    )
    const calldata = buildExecuteCalldata(commandsFor(URCommand.PERMIT2_TRANSFER_FROM_BATCH), [batch])
    expect(decodeUniversalRouterReview(calldata, LEGACY_COMMAND_TYPE_MASK)).toMatchObject({
      commands: [{ action: { kind: 'permit2Batch', transfers: [{ amount: literal(USE_RESOLVED_AMOUNT_SENTINEL) }] } }],
    })
    expect(
      decodeUniversalRouterReview(calldata, { commandTypeMask: COMMAND_TYPE_MASK, permit2BatchMapping: 'literal' })
    ).toMatchObject({
      commands: [{ action: { kind: 'permit2Batch', transfers: [{ amount: literal(USE_RESOLVED_AMOUNT_SENTINEL) }] } }],
    })
    expect(decodeUniversalRouterReview(calldata, COMMAND_TYPE_MASK)).toMatchObject({
      commands: [{ action: { kind: 'unrecognized' } }],
    })
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({ commands: [{ action: { kind: 'unrecognized' } }] })
    const subPlan = coder.encode(['bytes', 'bytes[]'], [commandsFor(URCommand.PERMIT2_TRANSFER_FROM_BATCH), [batch]])
    const nested = buildExecuteCalldata(commandsFor(URCommand.EXECUTE_SUB_PLAN), [subPlan])
    const mappedOptions = { commandTypeMask: COMMAND_TYPE_MASK, permit2BatchMapping: 'mapped' } as const
    expect(decodeUniversalRouterReview(calldata, mappedOptions)).toMatchObject({
      commands: [{ action: { kind: 'permit2Batch', transfers: [{ amount: { kind: 'resolved' } }] } }],
    })
    expect(decodeUniversalRouterReview(nested, mappedOptions)).toMatchObject({
      commands: [
        {
          action: {
            kind: 'subPlan',
            commands: [{ action: { kind: 'permit2Batch', transfers: [{ amount: { kind: 'resolved' } }] } }],
          },
        },
      ],
    })
    expect(decodeUniversalRouterReview(nested)).toMatchObject({
      commands: [{ action: { kind: 'subPlan', commands: [{ action: { kind: 'unrecognized' } }] } }],
    })
  })

  it('lists a Permit2 allowance batch and a full-precision portion', () => {
    const permit = coder.encode(
      [
        'tuple(tuple(address token, uint160 amount, uint48 expiration, uint48 nonce)[] details, address spender, uint256 sigDeadline)',
        'bytes',
      ],
      [{ details: [{ token: USDC, amount: 9n, expiration: 4n, nonce: 5n }], spender: RECIPIENT, sigDeadline: 6n }, '0x']
    )
    const portion = coder.encode(['address', 'address', 'uint256'], [DAI, RECIPIENT, 10n ** 18n])
    const unwrapExact = coder.encode(
      ['address', 'uint256'],
      [UNIVERSAL_ROUTER_MSG_SENDER, USE_RESOLVED_AMOUNT_SENTINEL]
    )
    const calldata = buildExecuteCalldata(
      commandsFor(URCommand.PERMIT2_PERMIT_BATCH, URCommand.PAY_PORTION_FULL_PRECISION, URCommand.UNWRAP_WETH_EXACT),
      [permit, portion, unwrapExact]
    )
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({
      commands: [
        {
          action: {
            kind: 'permit2AllowanceBatch',
            spender: addressRecipient(RECIPIENT),
            sigDeadline: 6n,
            details: [{ token: USDC.toLowerCase(), allowance: literal(9n), expiration: 4n, nonce: 5n }],
          },
        },
        { action: { payment: 'payPortionFull', portion: 10n ** 18n } },
        {
          action: {
            payment: 'unwrapExact',
            recipient: { kind: 'msgSender' },
            amount: { kind: 'resolved' },
          },
        },
      ],
    })
  })

  it('shows the Permit2 allowance instead of an unrecognized command', () => {
    const permit = coder.encode(
      ['address', 'uint160', 'uint48', 'uint48', 'address', 'uint256', 'bytes'],
      [USDC, (1n << 160n) - 1n, 1n, 2n, RECIPIENT, 3n, '0xabcd']
    )
    const calldata = buildExecuteCalldata(commandsFor(URCommand.PERMIT2_PERMIT), [permit])
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({
      commands: [
        {
          action: {
            kind: 'permit2Allowance',
            token: USDC.toLowerCase(),
            spender: addressRecipient(RECIPIENT),
            allowance: { kind: 'unlimited' },
            expiration: 1n,
            nonce: 2n,
            sigDeadline: 3n,
          },
        },
      ],
    })
  })

  it.each([0x40, 0x80 | 0x40])('keeps a non-Across command %s unrecognized', opcode => {
    const calldata = buildExecuteCalldata(commandsFor(opcode), ['0x'])
    expect(decodeUniversalRouterReview(calldata)).toEqual({
      kind: 'decoded',
      commands: [
        {
          opcode: opcode & 0x7f,
          allowRevert: (opcode & 0x80) !== 0,
          action: { kind: 'unrecognized' },
        },
      ],
    })
  })

  it('decodes an Across deposit only when the extended command mask is verified', () => {
    const deposit = coder.encode(
      [
        'tuple(address depositor, address recipient, address inputToken, address outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, address exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityDeadline, bytes message, bool useNative)',
      ],
      [
        {
          depositor: RECIPIENT,
          recipient: '0x2222222222222222222222222222222222222222',
          inputToken: USDC,
          outputToken: NATIVE_TOKEN_ADDRESS,
          inputAmount: CONTRACT_BALANCE_SENTINEL,
          outputAmount: 50n,
          destinationChainId: 10n,
          exclusiveRelayer: NATIVE_TOKEN_ADDRESS,
          quoteTimestamp: 1,
          fillDeadline: 2,
          exclusivityDeadline: 3,
          message: '0x',
          useNative: false,
        },
      ]
    )
    const calldata = buildExecuteCalldata(commandsFor(URCommand.ACROSS_V4_DEPOSIT_V3), [deposit])
    expect(decodeUniversalRouterReview(calldata)).toEqual({
      kind: 'decoded',
      commands: [{ opcode: 0x40, allowRevert: false, action: { kind: 'unrecognized' } }],
    })
    expect(decodeUniversalRouterReview(calldata, COMMAND_TYPE_MASK)).toMatchObject({
      commands: [
        {
          opcode: 0x40,
          action: {
            kind: 'acrossDeposit',
            depositor: RECIPIENT.toLowerCase(),
            inputToken: USDC.toLowerCase(),
            inputAmount: { kind: 'contractBalance' },
            outputAmount: 50n,
            destinationChainId: 10n,
            useNative: false,
          },
        },
      ],
    })
    expect(decodeUniversalRouterExecute(calldata)).toBeNull()
  })

  it('reports a malformed execute separately from unrelated calldata', () => {
    const calldata = buildExecuteCalldata(commandsFor(URCommand.WRAP_ETH), [])
    expect(decodeUniversalRouterReview(calldata)).toEqual({ kind: 'invalid' })
    expect(decodeUniversalRouterReview('0xdeadbeef')).toBeNull()
  })

  it('preserves routing and amount bounds for an ordinary swap', () => {
    const input = encodeV2Input({
      recipient: RECIPIENT,
      amountIn: 40n,
      amountOutMin: 25n,
      path: [USDC, DAI],
      payerIsUser: true,
    })
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V2_SWAP_EXACT_IN), [input])
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({
      kind: 'decoded',
      commands: [
        {
          action: {
            kind: 'swap',
            swap: {
              protocol: 'v2',
              recipient: addressRecipient(RECIPIENT),
              payer: 'user',
              fromToken: USDC.toLowerCase(),
              toToken: DAI.toLowerCase(),
              amountIn: literal(40n),
              amountOutMin: literal(25n),
            },
          },
        },
      ],
    })
  })

  it('reads a V4 swap together with its settle payer and take recipient', () => {
    const poolKey = {
      currency0: DAI,
      currency1: USDC,
      fee: 500,
      tickSpacing: 10,
      hooks: NATIVE_TOKEN_ADDRESS,
    }
    const swapParams = coder.encode(
      [
        'tuple(tuple(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, uint256 minHopPriceX36, bytes hookData)',
      ],
      [{ poolKey, zeroForOne: true, amountIn: 5n, amountOutMinimum: 4n, minHopPriceX36: 0n, hookData: '0x' }]
    )
    const settle = coder.encode(['address', 'uint256', 'bool'], [DAI, 5n, false])
    const take = coder.encode(['address', 'address', 'uint256'], [USDC, RECIPIENT, 4n])
    const actions =
      '0x' +
      [V4Action.SWAP_EXACT_IN_SINGLE, V4Action.SETTLE, V4Action.TAKE]
        .map(action => action.toString(16).padStart(2, '0'))
        .join('')
    const calldata = buildExecuteCalldata(commandsFor(URCommand.V4_SWAP), [
      coder.encode(['bytes', 'bytes[]'], [actions, [swapParams, settle, take]]),
    ])
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({
      commands: [
        {
          action: {
            kind: 'swap',
            swap: {
              protocol: 'v4',
              fromToken: DAI.toLowerCase(),
              toToken: USDC.toLowerCase(),
              amountIn: literal(5n),
              amountOutMin: literal(4n),
              payer: 'router',
              recipient: addressRecipient(RECIPIENT),
            },
          },
        },
      ],
    })
  })

  it('keeps a Permit2 spender sentinel as the literal grantee', () => {
    const permit = coder.encode(
      ['address', 'uint160', 'uint48', 'uint48', 'address', 'uint256', 'bytes'],
      [USDC, 9n, 1n, 2n, UNIVERSAL_ROUTER_MSG_SENDER, 3n, '0x']
    )
    const batch = coder.encode(
      [
        'tuple(tuple(address token, uint160 amount, uint48 expiration, uint48 nonce)[] details, address spender, uint256 sigDeadline)',
        'bytes',
      ],
      [
        {
          details: [{ token: USDC, amount: 9n, expiration: 4n, nonce: 5n }],
          spender: UNIVERSAL_ROUTER_ADDRESS_THIS,
          sigDeadline: 6n,
        },
        '0x',
      ]
    )
    const calldata = buildExecuteCalldata(commandsFor(URCommand.PERMIT2_PERMIT, URCommand.PERMIT2_PERMIT_BATCH), [
      permit,
      batch,
    ])
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({
      commands: [
        { action: { kind: 'permit2Allowance', spender: addressRecipient(UNIVERSAL_ROUTER_MSG_SENDER) } },
        { action: { kind: 'permit2AllowanceBatch', spender: addressRecipient(UNIVERSAL_ROUTER_ADDRESS_THIS) } },
      ],
    })
  })

  it.each([100n, 10_000n])('exposes a V4 portion of %s bips and every settle and take in order', bips => {
    const feeRecipient = '0x2222222222222222222222222222222222222222'
    const swap = encodeV4ExactInSingle(5n, 4n)
    const unrelatedSettle = coder.encode(['address', 'uint256', 'bool'], [WETH, 7n, true])
    const inputSettle = coder.encode(['address', 'uint256', 'bool'], [DAI, 10n, true])
    const unrelatedTake = coder.encode(['address', 'address', 'uint256'], [WETH, feeRecipient, 7n])
    const excessTake = coder.encode(['address', 'address', 'uint256'], [DAI, feeRecipient, 5n])
    const portion = coder.encode(['address', 'address', 'uint256'], [USDC, feeRecipient, bips])
    const takeAll = coder.encode(['address', 'uint256'], [USDC, 0n])
    expect(
      reviewV4(
        [
          V4Action.SWAP_EXACT_IN_SINGLE,
          V4Action.SETTLE,
          V4Action.SETTLE,
          V4Action.TAKE,
          V4Action.TAKE,
          V4Action.TAKE_PORTION,
          V4Action.TAKE_ALL,
        ],
        [swap, unrelatedSettle, inputSettle, unrelatedTake, excessTake, portion, takeAll]
      )
    ).toMatchObject({
      commands: [
        {
          action: {
            kind: 'swap',
            swap: {
              protocol: 'v4',
              payer: 'user',
              recipient: { kind: 'unspecified' },
              v4Payments: [
                { kind: 'settle', actionIndex: 1, token: WETH.toLowerCase(), payer: 'user', amount: literal(7n) },
                { kind: 'settle', actionIndex: 2, token: DAI.toLowerCase(), payer: 'user', amount: literal(10n) },
                {
                  kind: 'take',
                  actionIndex: 3,
                  token: WETH.toLowerCase(),
                  recipient: addressRecipient(feeRecipient),
                  amount: literal(7n),
                },
                {
                  kind: 'take',
                  actionIndex: 4,
                  token: DAI.toLowerCase(),
                  recipient: addressRecipient(feeRecipient),
                  amount: literal(5n),
                },
                {
                  kind: 'takePortion',
                  actionIndex: 5,
                  token: USDC.toLowerCase(),
                  recipient: addressRecipient(feeRecipient),
                  bips,
                },
                {
                  kind: 'takeAll',
                  actionIndex: 6,
                  token: USDC.toLowerCase(),
                  recipient: { kind: 'msgSender' },
                  amountMinimum: 0n,
                },
              ],
            },
          },
        },
      ],
    })
  })

  it('decodes V4 TAKE_ALL as a caller payment even with trailing words', () => {
    const swap = encodeV4ExactInSingle(5n, 4n)
    const settle = coder.encode(['address', 'uint256'], [DAI, 5n])
    const minimum = BigInt(RECIPIENT)
    const take = coder.encode(['address', 'uint256', 'uint256'], [USDC, minimum, 0n])
    expect(
      reviewV4([V4Action.SWAP_EXACT_IN_SINGLE, V4Action.SETTLE_ALL, V4Action.TAKE_ALL], [swap, settle, take])
    ).toMatchObject({
      commands: [
        {
          action: {
            kind: 'swap',
            swap: {
              recipient: { kind: 'msgSender' },
              v4Payments: [
                { kind: 'settleAll', actionIndex: 1, token: DAI.toLowerCase(), payer: 'user', amountMaximum: 5n },
                {
                  kind: 'takeAll',
                  actionIndex: 2,
                  token: USDC.toLowerCase(),
                  recipient: { kind: 'msgSender' },
                  amountMinimum: minimum,
                },
              ],
            },
          },
        },
      ],
    })
  })

  it('retains zero open deltas, contract balances, and literal amount bounds on V4 payments', () => {
    const swap = encodeV4ExactInSingle(5n, 4n)
    const settle = coder.encode(['address', 'uint256', 'bool'], [DAI, CONTRACT_BALANCE_SENTINEL, false])
    const take = coder.encode(['address', 'address', 'uint256'], [USDC, UNIVERSAL_ROUTER_MSG_SENDER, 0n])
    const takeLiteral = coder.encode(
      ['address', 'address', 'uint256'],
      [USDC, UNIVERSAL_ROUTER_MSG_SENDER, CONTRACT_BALANCE_SENTINEL]
    )
    expect(
      reviewV4(
        [V4Action.SWAP_EXACT_IN_SINGLE, V4Action.SETTLE, V4Action.TAKE, V4Action.TAKE],
        [swap, settle, take, takeLiteral]
      )
    ).toMatchObject({
      commands: [
        {
          action: {
            kind: 'swap',
            swap: {
              v4Payments: [
                { kind: 'settle', amount: { kind: 'contractBalance' } },
                { kind: 'take', amount: { kind: 'openDelta' } },
                { kind: 'take', amount: literal(CONTRACT_BALANCE_SENTINEL) },
              ],
            },
          },
        },
      ],
    })
  })

  it('leaves the V4 recipient unspecified when full takes name different addresses', () => {
    const other = '0x3333333333333333333333333333333333333333'
    const swap = encodeV4ExactInSingle(5n, 4n)
    const first = coder.encode(['address', 'address', 'uint256'], [USDC, RECIPIENT, 1n])
    const second = coder.encode(['address', 'address', 'uint256'], [USDC, other, 2n])
    expect(
      reviewV4([V4Action.SWAP_EXACT_IN_SINGLE, V4Action.TAKE, V4Action.TAKE], [swap, first, second])
    ).toMatchObject({
      commands: [{ action: { kind: 'swap', swap: { recipient: { kind: 'unspecified' } } } }],
    })
  })

  it('keeps the V4 recipient when every full take names the same address', () => {
    const swap = encodeV4ExactInSingle(5n, 4n)
    const first = coder.encode(['address', 'address', 'uint256'], [USDC, RECIPIENT, 1n])
    const second = coder.encode(['address', 'address', 'uint256'], [USDC, RECIPIENT, 3n])
    expect(
      reviewV4([V4Action.SWAP_EXACT_IN_SINGLE, V4Action.TAKE, V4Action.TAKE], [swap, first, second])
    ).toMatchObject({
      commands: [{ action: { kind: 'swap', swap: { recipient: addressRecipient(RECIPIENT) } } }],
    })
  })

  it('does not attribute a V4 swap to a settle for a different currency', () => {
    const swap = encodeV4ExactInSingle(5n, 4n)
    const settle = coder.encode(['address', 'uint256'], [USDC, 5n])
    expect(reviewV4([V4Action.SWAP_EXACT_IN_SINGLE, V4Action.SETTLE_ALL], [swap, settle])).toMatchObject({
      commands: [{ action: { kind: 'swap', swap: { payer: 'unspecified' } } }],
    })
  })

  it('leaves a V4 payer unspecified when settles for the input disagree', () => {
    const swap = encodeV4ExactInSingle(5n, 4n)
    const routerPays = coder.encode(['address', 'uint256', 'bool'], [DAI, 5n, false])
    const userPays = coder.encode(['address', 'uint256'], [DAI, 5n])
    expect(
      reviewV4([V4Action.SWAP_EXACT_IN_SINGLE, V4Action.SETTLE, V4Action.SETTLE_ALL], [swap, routerPays, userPays])
    ).toMatchObject({
      commands: [{ action: { kind: 'swap', swap: { payer: 'unspecified' } } }],
    })
  })

  it.each([
    [
      'a second swap',
      [V4Action.SWAP_EXACT_IN_SINGLE, V4Action.SWAP_EXACT_IN_SINGLE],
      [encodeV4ExactInSingle(5n, 4n), encodeV4ExactInSingle(1n, 1n)],
    ],
    ['an unread action', [V4Action.SWAP_EXACT_IN_SINGLE, 0x14], [encodeV4ExactInSingle(5n, 4n), '0x']],
    [
      'a swap that fails before a later one decodes',
      [V4Action.SWAP_EXACT_IN_SINGLE, V4Action.SWAP_EXACT_IN_SINGLE],
      ['0x', encodeV4ExactInSingle(5n, 4n)],
    ],
  ])('keeps a V4 plan unrecognized when it contains %s', (_label, actions, params) => {
    expect(reviewV4(actions, params)).toMatchObject({
      commands: [{ action: { kind: 'unrecognized' } }],
    })
  })

  it('reviews the commands nested in a sub-plan', () => {
    const nestedCommands = commandsFor(URCommand.TRANSFER)
    const nestedInput = coder.encode(['address', 'address', 'uint256'], [USDC, RECIPIENT, 3n])
    const subPlan = coder.encode(['bytes', 'bytes[]'], [nestedCommands, [nestedInput]])
    const calldata = buildExecuteCalldata(commandsFor(URCommand.EXECUTE_SUB_PLAN), [subPlan])
    expect(decodeUniversalRouterReview(calldata)).toMatchObject({
      commands: [
        {
          opcode: URCommand.EXECUTE_SUB_PLAN,
          action: {
            kind: 'subPlan',
            commands: [{ opcode: URCommand.TRANSFER, action: { payment: 'transfer', amount: literal(3n) } }],
          },
        },
      ],
    })
  })
})
