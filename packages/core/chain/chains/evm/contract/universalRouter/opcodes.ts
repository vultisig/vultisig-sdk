/**
 * Universal Router command byte mask. The high bit is the allow-revert flag.
 * The other 7 bits are the command identifier, so 0x40 is Across and must not
 * be read as command 0x00. The aggregate summary and the command review both
 * use this mask.
 * Source: https://github.com/Uniswap/universal-router/blob/main/contracts/libraries/Commands.sol
 */
export const COMMAND_TYPE_MASK = 0x7f

/** High bit of a command byte. The router continues after that command reverts. */
export const ALLOW_REVERT_FLAG = 0x80

/**
 * Universal Router command opcodes used by the swap summary and the approval review.
 * Source: https://github.com/Uniswap/universal-router/blob/main/contracts/libraries/Commands.sol
 */
export const URCommand = {
  V3_SWAP_EXACT_IN: 0x00,
  V3_SWAP_EXACT_OUT: 0x01,
  PERMIT2_TRANSFER_FROM: 0x02,
  PERMIT2_PERMIT_BATCH: 0x03,
  SWEEP: 0x04,
  TRANSFER: 0x05,
  PAY_PORTION: 0x06,
  PAY_PORTION_FULL_PRECISION: 0x07,
  V2_SWAP_EXACT_IN: 0x08,
  V2_SWAP_EXACT_OUT: 0x09,
  PERMIT2_PERMIT: 0x0a,
  WRAP_ETH: 0x0b,
  UNWRAP_WETH: 0x0c,
  PERMIT2_TRANSFER_FROM_BATCH: 0x0d,
  UNWRAP_WETH_EXACT: 0x0f,
  V4_SWAP: 0x10,
  RESOLVE: 0x15,
  EXECUTE_SUB_PLAN: 0x21,
  ACROSS_V4_DEPOSIT_V3: 0x40,
} as const

/**
 * V4 action opcodes encoded inside a V4_SWAP command's `actions` byte string.
 * Source: https://github.com/Uniswap/v4-periphery/blob/main/src/libraries/Actions.sol
 */
export const V4Action = {
  SWAP_EXACT_IN_SINGLE: 0x06,
  SWAP_EXACT_IN: 0x07,
  SWAP_EXACT_OUT_SINGLE: 0x08,
  SWAP_EXACT_OUT: 0x09,
  SETTLE: 0x0b,
  SETTLE_ALL: 0x0c,
  TAKE: 0x0e,
  TAKE_ALL: 0x0f,
  TAKE_PORTION: 0x10,
} as const

/**
 * Sentinel address V4 and this decoder use to represent native ETH. Zero
 * address matches the Currency.unwrap convention in v4-core.
 */
export const NATIVE_TOKEN_ADDRESS = '0x0000000000000000000000000000000000000000'

/**
 * `address(1)`. The router replaces this recipient with the caller for commands
 * that run through its recipient map. Across deposits do not.
 */
export const UNIVERSAL_ROUTER_MSG_SENDER = '0x0000000000000000000000000000000000000001'

/**
 * `address(2)`. The router replaces this recipient with the router contract.
 */
export const UNIVERSAL_ROUTER_ADDRESS_THIS = '0x0000000000000000000000000000000000000002'

/**
 * Sentinel sometimes passed as amountIn to signal "use the router's full
 * balance of the input token". Shows up in both V3/V2 and V4 swaps.
 */
export const CONTRACT_BALANCE_SENTINEL = 1n << 255n

/**
 * `type(uint128).max`. The current router replaces this exact amount with the
 * value written by a preceding RESOLVE command. Minimums and portions keep
 * their literal meaning.
 */
export const USE_RESOLVED_AMOUNT_SENTINEL = (1n << 128n) - 1n

/** `type(uint160).max`. Permit2 treats this allowance as unlimited. */
export const PERMIT2_UNLIMITED_ALLOWANCE = (1n << 160n) - 1n
