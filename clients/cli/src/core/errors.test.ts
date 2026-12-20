import { SwapError, SwapErrorCode } from '@vultisig/core-chain/swap/SwapError'
import { Chain, VaultError, VaultErrorCode, VaultImportError, VaultImportErrorCode } from '@vultisig/sdk'
import { describe, expect, it } from 'vitest'

import {
  AuthRequiredError,
  classifyError,
  ConfirmationRequiredError,
  ExitCode,
  ExternalServiceError,
  InsufficientBalanceError,
  InvalidAddressError,
  InvalidChainError,
  InvalidInputError,
  NetworkError,
  NoRouteError,
  PricingUnavailableError,
  toErrorJson,
  TokenNotFoundError,
  UnknownError,
  UsageError,
  VsigError,
} from './errors'

describe('classifyError', () => {
  it('returns VsigError instances unchanged', () => {
    const original = new InvalidChainError('bad chain')
    expect(classifyError(original)).toBe(original)
  })

  it('classifies unsupported chain errors', () => {
    const result = classifyError(new Error('Unsupported chain: FOO'))
    expect(result).toBeInstanceOf(InvalidChainError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.code).toBe('INVALID_CHAIN')
  })

  it('classifies invalid chain errors', () => {
    const result = classifyError(new Error('Invalid chain specified'))
    expect(result).toBeInstanceOf(InvalidChainError)
  })

  it('classifies unknown chain errors', () => {
    const result = classifyError(new Error('Unknown chain id'))
    expect(result).toBeInstanceOf(InvalidChainError)
  })

  it('classifies invalid address errors', () => {
    const result = classifyError(new Error('Invalid address format'))
    expect(result).toBeInstanceOf(InvalidAddressError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.code).toBe('INVALID_ADDRESS')
  })

  // The vault-free prep helpers (tools/prep/send.ts:60) throw this wording as a
  // plain Error, which `includes('invalid address')` does not match.
  it('classifies "Invalid receiver address" plain errors', () => {
    const result = classifyError(new Error('Invalid receiver address for chain Ethereum: 0xdeadbeef'))
    expect(result).toBeInstanceOf(InvalidAddressError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
  })

  it.each([
    ['Invalid receiver address for chain Bitcoin: iwMx271Cxwcfkm6SQBpxA', 'iwMx271Cxwcfkm6SQBpxA'],
    ['Invalid receiver address format for chain Ethereum: not-an-address', 'not-an-address'],
    ['Invalid receiver address for chain MayaChain: maya149ekcexampleaddress', 'maya149ekcexampleaddress'],
    [
      'Invalid receiver address for chain Ethereum: 0xAbCdef0123456789abcdef0123456789ABCDEF01 (EIP-55 checksum mismatch: this mixed-case address does not match its checksum, so it is probably mistyped. Re-copy it from a trusted source and try again.)',
      '0xAbCdef0123456789abcdef0123456789ABCDEF01',
    ],
  ])('J: preserves the full receiver in INVALID_ADDRESS context for %s', (message, address) => {
    const result = classifyError(new Error(message))
    expect(result).toBeInstanceOf(InvalidAddressError)
    expect(result.context).toEqual({ address })
  })

  it('B: classifies the wrapped XRP DestinationTag failure as INVALID_INPUT with a CLI hint', () => {
    const destination = 'rEb8TK3gBgk5auZkwc6sHnwrGVJH8DuaLh'
    const originalError = new Error(`XRP destination ${destination} requires a DestinationTag`)
    const message = `Failed to prepare send transaction: ${originalError.message}`
    const error = new VaultError(VaultErrorCode.InvalidConfig, message, originalError)
    const result = classifyError(error)
    expect(result).toBeInstanceOf(InvalidInputError)
    expect(result).toMatchObject({
      code: 'INVALID_INPUT',
      exitCode: ExitCode.INVALID_INPUT,
      message,
      hint: 'Pass --destination-tag <tag>',
    })
  })

  it('B: keeps a wrapped transient XRP DestinationTag lookup failure as UsageError', () => {
    const destination = 'rEb8TK3gBgk5auZkwc6sHnwrGVJH8DuaLh'
    const originalError = new Error(`Unable to verify whether XRP destination ${destination} requires a DestinationTag`)
    const message = `Failed to prepare send transaction: ${originalError.message}`
    const result = classifyError(new VaultError(VaultErrorCode.InvalidConfig, message, originalError))

    expect(result).toBeInstanceOf(UsageError)
    expect(result).not.toBeInstanceOf(InvalidInputError)
  })

  it('K: a receiver that merely contains the token-not-found wording stays INVALID_ADDRESS', () => {
    const receiver = 'Token "X" not found on Ethereum. Pass a token symbol'
    const result = classifyError(new Error(`Invalid receiver address for chain Ethereum: ${receiver}`))
    expect(result).toBeInstanceOf(InvalidAddressError)
    expect(result.code).toBe('INVALID_ADDRESS')
    expect(result.context).toEqual({ address: receiver })
  })

  it('K2: the prepare-wrapped token-not-found message still gets the CLI hint', () => {
    const message =
      'Failed to prepare send transaction: Token "0xdead" not found on Ethereum. Pass a known token id or add it with vault.addToken().'
    const result = classifyError(new Error(message))
    expect(result).toBeInstanceOf(InvalidInputError)
    expect(result.hint).toBe('Run "vultisig tokens Ethereum --add <address>" to track it')
  })

  it("D: classifies VaultBase's unknown-token InvalidConfig as INVALID_INPUT with a CLI command hint", () => {
    const message =
      'Token "0xdead" not found on Ethereum. Pass a token symbol or contract address, or add it with vault.addToken().'
    const error = new VaultError(VaultErrorCode.InvalidConfig, message)
    const result = classifyError(error)
    expect(result).toBeInstanceOf(InvalidInputError)
    expect(result).toMatchObject({
      code: 'INVALID_INPUT',
      exitCode: ExitCode.INVALID_INPUT,
      message,
      hint: 'Run "vultisig tokens Ethereum --add <address>" to track it',
    })
  })

  it('G: leaves raw AES-GCM authentication failures unclassified as password errors', () => {
    const message = 'Unsupported state or unable to authenticate data'
    const result = classifyError(new Error(message))
    expect(result).toBeInstanceOf(UnknownError)
    expect(result).toMatchObject({ code: 'UNKNOWN_ERROR', exitCode: ExitCode.UNKNOWN, message })
    expect(result.code).not.toBe('AUTH_REQUIRED')
    expect(result.message).not.toContain('Wrong vault password')
  })

  it('classifies bad address errors', () => {
    const result = classifyError(new Error('Bad address provided'))
    expect(result).toBeInstanceOf(InvalidAddressError)
  })

  it('classifies malformed address errors', () => {
    const result = classifyError(new Error('Malformed address'))
    expect(result).toBeInstanceOf(InvalidAddressError)
  })

  it('classifies insufficient balance errors', () => {
    const result = classifyError(new Error('Insufficient balance for transfer'))
    expect(result).toBeInstanceOf(InsufficientBalanceError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.code).toBe('INSUFFICIENT_BALANCE')
  })

  it('classifies no route errors', () => {
    const result = classifyError(new Error('No route found for this pair'))
    expect(result).toBeInstanceOf(NoRouteError)
    expect(result.exitCode).toBe(ExitCode.RESOURCE_NOT_FOUND)
  })

  it('classifies no swap errors', () => {
    const result = classifyError(new Error('No swap available'))
    expect(result).toBeInstanceOf(NoRouteError)
  })

  it('classifies no provider errors', () => {
    const result = classifyError(new Error('No provider for this route'))
    expect(result).toBeInstanceOf(NoRouteError)
  })

  it('classifies token not found errors', () => {
    const result = classifyError(new Error('Token not found: FAKECOIN'))
    expect(result).toBeInstanceOf(TokenNotFoundError)
    expect(result.exitCode).toBe(ExitCode.RESOURCE_NOT_FOUND)
    expect(result.code).toBe('TOKEN_NOT_FOUND')
  })

  it('classifies unknown token errors', () => {
    const result = classifyError(new Error('Unknown token identifier'))
    expect(result).toBeInstanceOf(TokenNotFoundError)
  })

  it('classifies pricing errors', () => {
    const result = classifyError(new Error('Pricing data unavailable'))
    expect(result).toBeInstanceOf(PricingUnavailableError)
    expect(result.exitCode).toBe(ExitCode.EXTERNAL_SERVICE)
    expect(result.retryable).toBe(true)
  })

  it('classifies price unavailable errors', () => {
    const result = classifyError(new Error('Price unavailable for ETH'))
    expect(result).toBeInstanceOf(PricingUnavailableError)
  })

  it('classifies price service errors', () => {
    const result = classifyError(new Error('Price service timeout'))
    expect(result).toBeInstanceOf(PricingUnavailableError)
  })

  it('classifies ECONNREFUSED as NetworkError', () => {
    const result = classifyError(new Error('connect ECONNREFUSED 127.0.0.1:443'))
    expect(result).toBeInstanceOf(NetworkError)
    expect(result.exitCode).toBe(ExitCode.NETWORK)
    expect(result.retryable).toBe(true)
  })

  it('classifies fetch failed as NetworkError', () => {
    const result = classifyError(new Error('fetch failed'))
    expect(result).toBeInstanceOf(NetworkError)
  })

  it('classifies socket hang up as NetworkError', () => {
    const result = classifyError(new Error('socket hang up'))
    expect(result).toBeInstanceOf(NetworkError)
  })

  it('falls back to UnknownError for unrecognized errors', () => {
    const result = classifyError(new Error('Something completely different'))
    expect(result).toBeInstanceOf(UnknownError)
    expect(result.exitCode).toBe(ExitCode.UNKNOWN)
    expect(result.code).toBe('UNKNOWN_ERROR')
  })

  it('is case-insensitive', () => {
    expect(classifyError(new Error('INVALID CHAIN'))).toBeInstanceOf(InvalidChainError)
    expect(classifyError(new Error('INSUFFICIENT BALANCE'))).toBeInstanceOf(InsufficientBalanceError)
    expect(classifyError(new Error('TOKEN NOT FOUND'))).toBeInstanceOf(TokenNotFoundError)
  })
})

describe('toErrorJson', () => {
  it('formats VsigError with all fields', () => {
    const err = new InvalidChainError('bad chain', 'Use a supported chain', ['vsig chains'])
    const json = toErrorJson(err)
    expect(json).toEqual({
      success: false,
      v: 1,
      error: {
        code: 'INVALID_CHAIN',
        exitCode: ExitCode.INVALID_INPUT,
        message: 'bad chain',
        hint: 'Use a supported chain',
        suggestions: ['vsig chains'],
        retryable: false,
      },
    })
  })

  it('formats VsigError without optional fields', () => {
    const err = new UsageError('bad args')
    const json = toErrorJson(err)
    expect(json.success).toBe(false)
    expect(json.v).toBe(1)
    expect(json.error.code).toBe('USAGE_ERROR')
    expect(json.error.message).toBe('bad args')
    expect(json.error.retryable).toBe(false)
    expect(json.error.suggestions).toBeUndefined()
  })

  it('formats retryable errors', () => {
    const err = new NetworkError('timeout')
    const json = toErrorJson(err)
    expect(json.error.retryable).toBe(true)
    expect(json.error.code).toBe('NETWORK_ERROR')
  })

  it('formats plain Error as UNKNOWN_ERROR', () => {
    const err = new Error('generic problem')
    const json = toErrorJson(err)
    expect(json).toEqual({
      success: false,
      v: 1,
      error: {
        code: 'UNKNOWN_ERROR',
        exitCode: ExitCode.UNKNOWN,
        message: 'generic problem',
        retryable: false,
      },
    })
  })

  it('includes exitCode in JSON output', () => {
    const err = new NetworkError('timeout')
    const json = toErrorJson(err)
    expect(json.error.exitCode).toBe(ExitCode.NETWORK)
  })

  it('includes hint for AuthRequiredError', () => {
    const err = new AuthRequiredError()
    const json = toErrorJson(err)
    expect(json.error.code).toBe('AUTH_REQUIRED')
    expect(json.error.exitCode).toBe(ExitCode.AUTH_REQUIRED)
    expect(json.error.hint).toBe('Ensure your vault is unlocked')
    expect(json.error.suggestions).toEqual(['vsig vaults', 'vsig create'])
  })
})

describe('error class properties', () => {
  it('NetworkError is retryable', () => {
    const err = new NetworkError('timeout')
    expect(err.retryable).toBe(true)
    expect(err.exitCode).toBe(ExitCode.NETWORK)
  })

  it('PricingUnavailableError is retryable', () => {
    const err = new PricingUnavailableError('no price')
    expect(err.retryable).toBe(true)
    expect(err.exitCode).toBe(ExitCode.EXTERNAL_SERVICE)
  })

  it('UsageError is not retryable', () => {
    const err = new UsageError('bad args')
    expect(err.retryable).toBe(false)
  })

  it('UnknownError has correct properties', () => {
    const err = new UnknownError('unexpected')
    expect(err.retryable).toBe(false)
    expect(err.exitCode).toBe(ExitCode.UNKNOWN)
    expect(err.code).toBe('UNKNOWN_ERROR')
  })

  it('all errors extend VsigError', () => {
    expect(new UsageError('x')).toBeInstanceOf(VsigError)
    expect(new AuthRequiredError()).toBeInstanceOf(VsigError)
    expect(new NetworkError('x')).toBeInstanceOf(VsigError)
    expect(new InvalidChainError('x')).toBeInstanceOf(VsigError)
    expect(new InvalidAddressError('x')).toBeInstanceOf(VsigError)
    expect(new InsufficientBalanceError('x')).toBeInstanceOf(VsigError)
    expect(new NoRouteError('x')).toBeInstanceOf(VsigError)
    expect(new TokenNotFoundError('x')).toBeInstanceOf(VsigError)
    expect(new PricingUnavailableError('x')).toBeInstanceOf(VsigError)
    expect(new UnknownError('x')).toBeInstanceOf(VsigError)
  })

  it('all errors extend Error', () => {
    expect(new UsageError('x')).toBeInstanceOf(Error)
    expect(new NetworkError('x')).toBeInstanceOf(Error)
    expect(new UnknownError('x')).toBeInstanceOf(Error)
  })
})

describe('ConfirmationRequiredError', () => {
  it('has a stable code and dedicated exit code (not UNKNOWN/7)', () => {
    const err = new ConfirmationRequiredError('Transaction requires confirmation.', 'Pass --yes to confirm.')
    expect(err).toBeInstanceOf(VsigError)
    expect(err).toBeInstanceOf(Error)
    expect(err.code).toBe('CONFIRMATION_REQUIRED')
    expect(err.exitCode).toBe(ExitCode.CONFIRMATION_REQUIRED)
    expect(err.exitCode).not.toBe(ExitCode.UNKNOWN)
    expect(err.retryable).toBe(false)
    expect(err.hint).toBe('Pass --yes to confirm.')
  })

  it('is returned unchanged by classifyError', () => {
    const original = new ConfirmationRequiredError('needs confirmation')
    expect(classifyError(original)).toBe(original)
  })

  it('serializes to a stable JSON envelope', () => {
    const json = toErrorJson(new ConfirmationRequiredError('Swap requires confirmation.', 'Pass --yes to confirm.'))
    expect(json).toEqual({
      success: false,
      v: 1,
      error: {
        code: 'CONFIRMATION_REQUIRED',
        exitCode: ExitCode.CONFIRMATION_REQUIRED,
        message: 'Swap requires confirmation.',
        hint: 'Pass --yes to confirm.',
        retryable: false,
      },
    })
  })
})

describe('classifyError with VaultError', () => {
  it('maps UnsupportedChain to InvalidChainError', () => {
    const err = new VaultError(VaultErrorCode.UnsupportedChain, 'chain not supported')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(InvalidChainError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.message).toBe('chain not supported')
  })

  it('maps ChainNotSupported to InvalidChainError', () => {
    const err = new VaultError(VaultErrorCode.ChainNotSupported, 'no support')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(InvalidChainError)
  })

  it('maps NetworkError to NetworkError with retryable', () => {
    const err = new VaultError(VaultErrorCode.NetworkError, 'connection failed')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(NetworkError)
    expect(result.exitCode).toBe(ExitCode.NETWORK)
    expect(result.retryable).toBe(true)
  })

  it('maps BalanceFetchFailed to NetworkError', () => {
    const err = new VaultError(VaultErrorCode.BalanceFetchFailed, 'fetch failed')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(NetworkError)
    expect(result.retryable).toBe(true)
  })

  it('unwraps BalanceFetchFailed to reveal inner invalid-chain error', () => {
    const inner = new VaultError(VaultErrorCode.InvalidConfig, 'Unknown chain: "ethreum". Available: [Ethereum]')
    const wrapped = new VaultError(
      VaultErrorCode.BalanceFetchFailed,
      'Failed to fetch balance for ethreum: VaultError: Unknown chain: "ethreum"',
      inner
    )
    const result = classifyError(wrapped)
    expect(result).toBeInstanceOf(InvalidChainError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.retryable).toBe(false)
    expect(result.context).toEqual({ chain: 'ethreum' })
  })

  it('unwraps a QBTC address derivation failure as non-retryable invalid input', () => {
    const derivation = new VaultError(
      VaultErrorCode.AddressDerivationFailed,
      'Failed to derive address for QBTC',
      new Error('Vault has no ML-DSA-65 public key (required for QBTC address derivation)')
    )
    const wrapped = new VaultError(
      VaultErrorCode.BalanceFetchFailed,
      'Failed to fetch balance for QBTC: VaultError: Failed to derive address for QBTC',
      derivation
    )

    const result = classifyError(wrapped)

    expect(result).toBeInstanceOf(InvalidInputError)
    expect(result).toMatchObject({
      code: 'INVALID_INPUT',
      exitCode: ExitCode.INVALID_INPUT,
      retryable: false,
      hint: 'This vault has no ML-DSA-65 key. On a fast vault, run "vultisig add-mldsa --email <email>" to add one.',
    })
  })

  it('keeps unrelated address derivation failures under the pre-existing unknown classification', () => {
    const err = new VaultError(
      VaultErrorCode.AddressDerivationFailed,
      'Failed to derive address for Ethereum',
      new Error('WalletCore init failed')
    )

    const result = classifyError(err)

    expect(result).toBeInstanceOf(UnknownError)
    expect(result).toMatchObject({ code: 'UNKNOWN_ERROR', exitCode: ExitCode.UNKNOWN, retryable: false })
  })

  it('maps InvalidConfig with "Unknown chain" message to InvalidChainError', () => {
    const err = new VaultError(VaultErrorCode.InvalidConfig, 'Unknown chain: "foo". Available: [Ethereum]')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(InvalidChainError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.retryable).toBe(false)
  })

  // `send` raises InvalidConfig for a bad receiver (VaultBase.ts:1051) while
  // address-book already reported INVALID_ADDRESS/4 for the same class. The
  // README documents 4, so the UsageError/1 default was a documented-vs-actual lie.
  it('maps InvalidConfig with an "Invalid receiver address" message to InvalidAddressError/4', () => {
    const err = new VaultError(VaultErrorCode.InvalidConfig, 'Invalid receiver address for chain Ethereum: 0xdeadbeef')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(InvalidAddressError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.retryable).toBe(false)
    expect(result.context).toMatchObject({ address: '0xdeadbeef' })
  })

  it('maps Timeout to NetworkError with retryable', () => {
    const err = new VaultError(VaultErrorCode.Timeout, 'request timed out')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(NetworkError)
    expect(result.retryable).toBe(true)
  })

  it('maps InvalidAmount to InvalidInputError', () => {
    const err = new VaultError(VaultErrorCode.InvalidAmount, 'bad amount')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(InvalidInputError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
  })

  it('includes a swap minimum in INVALID_INPUT context and guidance', () => {
    const message = 'Amount is below the minimum for this swap. Minimum is ~0.0042 ETH. Please increase the amount.'
    const swapError = new SwapError(SwapErrorCode.AmountBelowMinimum, message, {
      minAmountInHuman: '0.0042',
      ticker: 'ETH',
      minAmountInBaseUnits: '4200000000000000',
    })

    const result = classifyError(new VaultError(VaultErrorCode.InvalidAmount, message, swapError))

    expect(result.code).toBe('INVALID_INPUT')
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.context).toEqual({
      minimum: '0.0042',
      ticker: 'ETH',
      minimumBaseUnits: '4200000000000000',
    })
    expect(result.hint).toContain('0.0042 ETH')
  })

  it('keeps InvalidAmount at exit 4 without fabricating minimum context', () => {
    const message = 'Amount is below the minimum of the available swap providers. Please increase the amount.'
    const result = classifyError(
      new VaultError(VaultErrorCode.InvalidAmount, message, new SwapError(SwapErrorCode.AmountTooSmall, message))
    )

    expect(result.code).toBe('INVALID_INPUT')
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.context?.minimum).toBeUndefined()
  })

  it.each([
    'Amount 0.00001019 BTC is below the network dust threshold at the current fee rate; increase the amount and try again.',
    'Failed to build transaction: insufficient balance (Error_not_enough_utxos)',
  ])('maps a UTXO planner input failure to INVALID_INPUT/4: %s', message => {
    const result = classifyError(new VaultError(VaultErrorCode.InvalidAmount, message))

    expect(result).toBeInstanceOf(InvalidInputError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.retryable).toBe(false)
    expect(result.message).toBe(message)
  })

  it('maps InvalidConfig to UsageError', () => {
    const err = new VaultError(VaultErrorCode.InvalidConfig, 'bad config')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(UsageError)
  })

  it('maps UnsupportedToken to TokenNotFoundError', () => {
    const err = new VaultError(VaultErrorCode.UnsupportedToken, 'token not supported')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(TokenNotFoundError)
    expect(result.exitCode).toBe(ExitCode.RESOURCE_NOT_FOUND)
  })

  it('maps BroadcastFailed to ExternalServiceError', () => {
    const err = new VaultError(VaultErrorCode.BroadcastFailed, 'broadcast failed')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(ExternalServiceError)
    expect(result.exitCode).toBe(ExitCode.EXTERNAL_SERVICE)
    expect(result.retryable).toBe(true)
  })

  it('maps GasEstimationFailed to InvalidInputError', () => {
    const err = new VaultError(VaultErrorCode.GasEstimationFailed, 'gas error')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(InvalidInputError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.retryable).toBe(false)
  })

  it('maps SigningFailed to UnknownError', () => {
    const err = new VaultError(VaultErrorCode.SigningFailed, 'sign failed')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(UnknownError)
    expect(result.exitCode).toBe(ExitCode.UNKNOWN)
  })

  it('maps a 32-byte SigningFailed to InvalidInputError (exit 4), not UnknownError', () => {
    // A wrong-length sign input surfaces as VaultError(SigningFailed) because
    // FastVault.signBytes wraps the inner error (FastVault.ts) — this is the ONLY
    // path that maps that shape to INVALID_INPUT/4 (task finding #3); the plain-Error
    // 32-byte heuristic covers only non-VaultError errors. Pins the branch that was
    // previously unreachable from any test.
    const err = new VaultError(VaultErrorCode.SigningFailed, 'signBytes failed: message must be 32 bytes')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(InvalidInputError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.retryable).toBe(false)
  })

  it('maps unhandled codes to UnknownError', () => {
    const err = new VaultError(VaultErrorCode.InvalidVault, 'bad vault')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(UnknownError)
  })

  it('takes priority over string matching', () => {
    const err = new VaultError(VaultErrorCode.InvalidAmount, 'unsupported chain in amount')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(InvalidInputError)
  })
})

describe('classifyError with VaultImportError', () => {
  it('maps PASSWORD_REQUIRED to AuthRequiredError', () => {
    const err = new VaultImportError(VaultImportErrorCode.PASSWORD_REQUIRED, 'password needed')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(AuthRequiredError)
    expect(result.exitCode).toBe(ExitCode.AUTH_REQUIRED)
  })

  it('maps INVALID_PASSWORD to the shared password-or-corruption AuthRequiredError', () => {
    const err = new VaultImportError(VaultImportErrorCode.INVALID_PASSWORD, 'wrong password')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(AuthRequiredError)
    expect(result.message).toBe('Wrong vault password, or the vault data is corrupted')
    expect(result.hint).toBe('Check the password and try again; if it is correct, re-import the vault from a backup')
  })

  it('maps INVALID_FILE_FORMAT to InvalidInputError', () => {
    const err = new VaultImportError(VaultImportErrorCode.INVALID_FILE_FORMAT, 'bad file')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(InvalidInputError)
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
  })

  it('maps CORRUPTED_DATA to InvalidInputError', () => {
    const err = new VaultImportError(VaultImportErrorCode.CORRUPTED_DATA, 'corrupted')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(InvalidInputError)
  })

  it('maps UNSUPPORTED_FORMAT to InvalidInputError', () => {
    const err = new VaultImportError(VaultImportErrorCode.UNSUPPORTED_FORMAT, 'unsupported')
    const result = classifyError(err)
    expect(result).toBeInstanceOf(InvalidInputError)
  })

  it('gives duplicate imports a CLI-native replacement instruction', () => {
    const err = new VaultImportError(VaultImportErrorCode.DUPLICATE_VAULT, 'pass a TypeScript option')
    const result = classifyError(err)

    expect(result).toBeInstanceOf(UsageError)
    expect(result.message).toContain('--replace')
    expect(result.message).not.toContain('TypeScript')
  })
})

describe('anticipated CLI taxonomy regressions', () => {
  it.each([
    ['No vault found matching: missing', 'VAULT_NOT_FOUND', ExitCode.RESOURCE_NOT_FOUND],
    ['Vault not found: "missing"', 'VAULT_NOT_FOUND', ExitCode.RESOURCE_NOT_FOUND],
    ['Invalid currency', 'INVALID_INPUT', ExitCode.INVALID_INPUT],
    ['Invalid amount', 'INVALID_INPUT', ExitCode.INVALID_INPUT],
    ['Invalid mnemonic phrase', 'INVALID_INPUT', ExitCode.INVALID_INPUT],
    ['signBytes failed: message must be 32 bytes', 'INVALID_INPUT', ExitCode.INVALID_INPUT],
  ])('maps %s to %s / exit %i', (message, code, exitCode) => {
    const result = classifyError(new Error(message))
    expect(result.code).toBe(code)
    expect(result.exitCode).toBe(exitCode)
    expect(result.retryable).toBe(false)
  })

  it('maps filesystem ENOENT to non-retryable invalid input', () => {
    const err = Object.assign(new Error("ENOENT: no such file or directory, open '/tmp/missing.vult'"), {
      code: 'ENOENT',
    })
    const result = classifyError(err)
    expect(result.code).toBe('INVALID_INPUT')
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.retryable).toBe(false)
  })

  it('maps SDK VaultNotFound to exit 5', () => {
    const result = classifyError(new VaultError(VaultErrorCode.VaultNotFound, 'Vault missing was not found'))
    expect(result.code).toBe('VAULT_NOT_FOUND')
    expect(result.exitCode).toBe(ExitCode.RESOURCE_NOT_FOUND)
  })

  it('maps sign-time wrong password to the same auth slot as import wrong password', () => {
    const signError = new VaultError(VaultErrorCode.InvalidConfig, 'Failed to unlock vault: invalid password')
    const importError = new VaultImportError(VaultImportErrorCode.INVALID_PASSWORD, 'wrong password')
    expect(classifyError(signError).exitCode).toBe(ExitCode.AUTH_REQUIRED)
    expect(classifyError(importError).exitCode).toBe(ExitCode.AUTH_REQUIRED)
  })

  it('maps permanent raw-transaction decode rejection to invalid input without retry advice', () => {
    const err = new VaultError(
      VaultErrorCode.BroadcastFailed,
      'Failed to broadcast raw transaction on Ethereum: failed to decode signed transaction'
    )
    const result = classifyError(err)
    expect(result.code).toBe('INVALID_INPUT')
    expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
    expect(result.retryable).toBe(false)
    expect(result.suggestions).toBeUndefined()
  })

  it('keeps transient broadcast failures retryable', () => {
    const result = classifyError(
      new VaultError(VaultErrorCode.BroadcastFailed, 'Failed to broadcast raw transaction on Ethereum: RPC unavailable')
    )
    expect(result.code).toBe('EXTERNAL_SERVICE')
    expect(result.exitCode).toBe(ExitCode.EXTERNAL_SERVICE)
    expect(result.retryable).toBe(true)
  })

  describe('non-EVM permanent broadcast rejections', () => {
    const expectPermanent = (err: VaultError) => {
      const result = classifyError(err)
      expect(result.code).toBe('INVALID_INPUT')
      expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
      expect(result.retryable).toBe(false)
      expect(result.suggestions).toBeUndefined()
    }

    const expectTransient = (err: VaultError) => {
      const result = classifyError(err)
      expect(result.code).toBe('EXTERNAL_SERVICE')
      expect(result.exitCode).toBe(ExitCode.EXTERNAL_SERVICE)
      expect(result.retryable).toBe(true)
    }

    // Verbatim `context.error` captured from api.blockchair.com/bitcoin/push/transaction
    // (2026-07-17) by pushing an undecodable payload. Blockchair reformats bitcoind's
    // reply and drops the numeric reject code, so this sentence — not `RPC error -26:` —
    // is what actually reaches the classifier.
    const BLOCKCHAIR_DECODE_FAILURE =
      'Invalid transaction. Error: TX decode failed. Make sure the tx has at least one input.'

    it('maps the real Blockchair decode rejection to non-retryable input', () => {
      expectPermanent(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          `Failed to broadcast raw transaction on Bitcoin: Failed to broadcast transaction: ${BLOCKCHAIR_DECODE_FAILURE}`
        )
      )
    })

    it('maps the same decode rejection through the signed-resolver wrapper too', () => {
      expectPermanent(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          `Failed to broadcast transaction on Bitcoin: Failed to broadcast transaction: ${BLOCKCHAIR_DECODE_FAILURE}`
        )
      )
    })

    // bitcoind's -26 is a bucket ("rejected by network rules"), not a verdict: it also
    // covers cases where the identical signed bytes succeed later. Blockchair never
    // surfaces the code anyway, so matching the bucket would only ever strand these.
    it.each([
      ['non-final', 'locktime has not yet been reached'],
      ['too-long-mempool-chain', 'unconfirmed ancestors still in the mempool'],
      ['min relay fee not met', 'mempool min fee falls as congestion clears'],
    ])('keeps a recoverable UTXO rejection (%s) retryable', (reason, _why) => {
      expectTransient(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          `Failed to broadcast raw transaction on Bitcoin: Failed to broadcast transaction: Invalid transaction. Error: ${reason}`
        )
      )
    })

    // "Already in block chain" means the tx LANDED. It must never be reported as invalid
    // input — telling a user their encoding is bad about a confirmed tx can push them to
    // rebuild and pay twice. The signed path swallows this via verifyBroadcastByHash;
    // if it ever reaches the CLI, retryable is the lesser evil (an idempotent no-op).
    it('never calls an already-confirmed UTXO tx invalid input', () => {
      expectTransient(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast raw transaction on Bitcoin: Failed to broadcast transaction: Invalid transaction. Error: Transaction already in block chain'
        )
      )
    })

    it('keeps a UTXO Blockchair transport failure retryable', () => {
      expectTransient(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast raw transaction on Bitcoin: HTTP 503 Service Unavailable'
        )
      )
    })

    it('maps a Solana preflight deserialize rejection to non-retryable input', () => {
      expectPermanent(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast transaction on Solana: Simulation failed. Message: failed to deserialize transaction'
        )
      )
    })

    it('maps the Solana raw-broadcast base58 decoder rejection to non-retryable input', () => {
      expectPermanent(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast raw transaction on Solana: Non-base58 character'
        )
      )
    })

    it('keeps a Solana blockhash miss retryable after the resolver exhausts its bounded retries', () => {
      expectTransient(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast transaction on Solana: Simulation failed. Message: BlockhashNotFound'
        )
      )
    })

    // Sui is retiring JSON-RPC: broadcasts go over gRPC, so the rejection carries a
    // grpc-status NAME (string) instead of the old numeric -32002, and grpc-web
    // percent-encodes the message trailer. Both fixtures below are verbatim mainnet
    // captures from `fullnode.mainnet.sui.io`.
    it('maps a Sui transaction-execution client rejection to non-retryable input', () => {
      const rpcError = Object.assign(new Error('Invalid user signature: Expect 1 signer signatures but got 0'), {
        code: 'INVALID_ARGUMENT',
      })
      expectPermanent(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          `Failed to broadcast transaction on Sui: ${rpcError.message}`,
          rpcError
        )
      )
    })

    it.each([
      [
        'malformed signature',
        'invalid%20signature:%20error%20converting%20from%20protobuf:%20field:%20bcs%20reason:%20FIELD_INVALID%20description:%20missing%20signature%20scheme%20flag',
      ],
      ['no signatures', 'Invalid%20user%20signature:%20Expect%201%20signer%20signatures%20but%20got%200'],
      [
        'malformed transaction bytes',
        'invalid%20transaction:%20error%20converting%20from%20protobuf:%20field:%20bcs%20reason:%20FIELD_INVALID',
      ],
    ])('decodes the percent-encoded grpc-message trailer (%s)', (_label, encoded) => {
      // A regex with literal spaces never matches the raw wire text — without decoding,
      // every permanent Sui rejection would be misread as retryable and re-broadcast.
      const rpcError = Object.assign(new Error(encoded), {
        code: 'INVALID_ARGUMENT',
      })
      expectPermanent(
        new VaultError(VaultErrorCode.BroadcastFailed, `Failed to broadcast transaction on Sui: ${encoded}`, rpcError)
      )
    })

    it('keeps a Sui rejection retryable when the grpc status is not INVALID_ARGUMENT', () => {
      // UNAVAILABLE / NOT_FOUND / DEADLINE_EXCEEDED are node-or-network conditions; the
      // identical signed bytes can still land on a retry.
      const rpcError = Object.assign(new Error('invalid%20signature:%20whatever'), { code: 'UNAVAILABLE' })
      expectTransient(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          `Failed to broadcast transaction on Sui: ${rpcError.message}`,
          rpcError
        )
      )
    })

    it('maps the Sui raw-broadcast required-fields guard to non-retryable input', () => {
      expectPermanent(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Sui broadcast requires JSON with "unsignedTx" and "signature" fields'
        )
      )
    })

    it('keeps a Sui server-busy failure retryable', () => {
      const rpcError = Object.assign(new Error('Server busy'), {
        code: 'UNAVAILABLE',
      })
      expectTransient(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          `Failed to broadcast transaction on Sui: ${rpcError.message}`,
          rpcError
        )
      )
    })

    it('keeps a Sui INVALID_ARGUMENT rejection retryable when the message is not a recognized permanent signal', () => {
      // INVALID_ARGUMENT is still a bucket covering more than signature/decode failures —
      // an unrecognized message under that status must not be blanket-matched to permanent.
      const rpcError = Object.assign(new Error('Insufficient gas budget for this transaction'), {
        code: 'INVALID_ARGUMENT',
      })
      expectTransient(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          `Failed to broadcast transaction on Sui: ${rpcError.message}`,
          rpcError
        )
      )
    })

    it('maps a Cosmos ABCI CheckTx rejection to non-retryable input', () => {
      expectPermanent(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast transaction on Cosmos: Broadcasting transaction failed with code 2 (codespace: sdk). Log: tx parse error'
        )
      )
    })

    // A CheckTx rejection never increments the account sequence, so a tx rejected on
    // mutable chain state stays replayable verbatim once that state changes. These are
    // recoverable and must not be declared permanent.
    it.each([
      [5, '100000uatom is smaller than 500000uatom: insufficient funds', 'the account can be funded'],
      [13, 'insufficient fee: got 100uatom, required 500uatom', 'min-gas-prices is node-local config'],
      [9, 'account vultisig1abc does not exist: unknown address', 'the account materializes on first receipt'],
    ])('keeps a state-dependent Cosmos rejection (code %i) retryable', (code, log, _why) => {
      expectTransient(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          `Failed to broadcast transaction on Cosmos: Broadcasting transaction failed with code ${code} (codespace: sdk). Log: ${log}`
        )
      )
    })

    it('classifies a stale Cosmos account sequence as non-retryable and requires re-signing', () => {
      const result = classifyError(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast transaction on Cosmos: Broadcasting transaction failed with code 32 (codespace: sdk). Log: account sequence mismatch, expected 5, got 4: incorrect account sequence'
        )
      )

      expect(result).toBeInstanceOf(InvalidInputError)
      expect(result.retryable).toBe(false)
      expect(result.hint).toContain('start a new signing ceremony')
      expect(result.hint).toContain('cannot succeed')
    })

    it('keeps a future Cosmos account sequence retryable while its predecessor is pending', () => {
      const result = classifyError(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast transaction on Cosmos: Broadcasting transaction failed with code 32 (codespace: sdk). Log: account sequence mismatch, expected 4, got 5: incorrect account sequence'
        )
      )

      expect(result).toBeInstanceOf(ExternalServiceError)
      expect(result.retryable).toBe(true)
      expect(result.hint).toContain('future account sequence')
    })

    it('keeps a Cosmos rejection from a non-root codespace retryable', () => {
      // A module-specific codespace (e.g. wasm) can reuse root-codespace-style numeric
      // codes for unrelated conditions, so the allowlist only applies to "codespace: sdk".
      // The code AND log below both match an allowlist entry, so the codespace gate is the
      // only thing keeping this retryable — delete that gate and this test goes red.
      expectTransient(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast transaction on Cosmos: Broadcasting transaction failed with code 2 (codespace: wasm). Log: tx parse error'
        )
      )
    })

    it('keeps a Cosmos rejection whose log contradicts its code retryable', () => {
      // Code 2 is allowlisted, but its canonical message is "tx parse error". A log that
      // reports something else means we have not positively identified the failure, so it
      // stays retryable. The code/log pairing requirement is the only thing keeping this
      // retryable — drop the log match and this test goes red.
      expectTransient(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast transaction on Cosmos: Broadcasting transaction failed with code 2 (codespace: sdk). Log: insufficient fee: got 100uatom, required 500uatom'
        )
      )
    })

    it('keeps a Cosmos RPC transport failure retryable', () => {
      expectTransient(
        new VaultError(VaultErrorCode.BroadcastFailed, 'Failed to broadcast transaction on Cosmos: request timed out')
      )
    })

    // Chains whose kind has no family predicate (ripple/ton/tron/polkadot/cardano/...)
    // must fall through to retryable rather than borrow another family's vocabulary.
    it.each([Chain.Ripple, Chain.Tron, Chain.Polkadot])(
      'keeps a rejection on a family without a classifier (%s) retryable',
      chain => {
        expectTransient(
          new VaultError(
            VaultErrorCode.BroadcastFailed,
            `Failed to broadcast transaction on ${chain}: invalid signature`
          )
        )
      }
    )

    it('resolves the chain from the SDK wrapper, not from chain-labelled text inside the payload', () => {
      // Solana folds program logs into the message and a program controls its own `msg!`
      // text. A log mentioning another chain must not hand this error to that chain's
      // predicate — here the EVM one, whose vocabulary would match "invalid signature"
      // and wrongly strand a Solana failure as permanent.
      expectTransient(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast transaction on Solana: Simulation failed. Message: Error processing Instruction 0. Logs: ["Program log: bridged on Ethereum: invalid signature"]'
        )
      )
    })
  })

  // A Cosmos tx that is INCLUDED in a block but FAILS execution (DeliverTx code !== 0)
  // is a fundamentally different animal from a CheckTx rejection: it is on-chain, the
  // account sequence is CONSUMED and the gas is spent, so the identical signed bytes can
  // never re-land. cosmjs surfaces it as `Error when broadcasting tx <hash> at height
  // <N>. Code: <c>; Raw log: <log>` (verbatim from @cosmjs/stargate), wrapped by
  // BroadcastService. It must be non-retryable regardless of the SDK code — the opposite
  // posture from the same code on the CheckTx path.
  describe('Cosmos DeliverTx on-chain execution failure', () => {
    // A real Cosmos tx hash is 64 uppercase hex chars (SHA-256). The classifier now
    // requires that exact shape so chain-controlled text can't fake the marker.
    const HASH = 'A1B2C3D4E5F6A7B8C9D0E1F2A3B4C5D6E7F8A9B0C1D2E3F4A5B6C7D8E9F0A1B2'
    const deliverTxError = (chain: string, hash: string, code: number, rawLog: string) =>
      new VaultError(
        VaultErrorCode.BroadcastFailed,
        `Failed to broadcast transaction on ${chain}: Error when broadcasting tx ${hash} at height 1234567. Code: ${code}; Raw log: ${rawLog}`
      )

    it('classifies a DeliverTx failure as non-retryable input, not a retryable node error', () => {
      const result = classifyError(deliverTxError('Cosmos', HASH, 5, 'insufficient funds'))
      expect(result.code).toBe('INVALID_INPUT')
      expect(result.exitCode).toBe(ExitCode.INVALID_INPUT)
      expect(result.retryable).toBe(false)
    })

    it('gives an honest, on-chain-aware message (not "node may be temporarily unavailable / Retry")', () => {
      const result = classifyError(deliverTxError('THORChain', HASH, 99, 'refund reason 108: memo error'))
      // The hint must tell the truth about an on-chain failure, and must NOT be the
      // transient-node hint or invite a plain retry of the same bytes.
      expect(result.hint).toMatch(/on-chain/i)
      expect(result.hint).not.toMatch(/temporarily unavailable/i)
      expect(result.suggestions ?? []).not.toContain('Retry the transaction')
      // Honest about the stage-dependent reality: it must NOT claim the sequence was
      // consumed as universal fact (an ante-stage failure leaves it intact).
      expect(result.hint).not.toMatch(/sequence is consumed|sequence was consumed/i)
      // The cosmjs message (hash/height/code/rawLog) is preserved verbatim.
      expect(result.message).toContain(HASH)
    })

    // SDK code 5 ("insufficient funds") is RETRYABLE on the CheckTx path (it never touched
    // the chain — see COSMOS_PERMANENT_SDK_CODES). A DeliverTx failure has an authoritative
    // on-chain result, so it is classified non-retryable and routed to inspect-the-hash.
    it('classifies DeliverTx code 5 non-retryable while CheckTx code 5 stays retryable', () => {
      const deliverTx = classifyError(deliverTxError('Cosmos', HASH, 5, 'insufficient funds'))
      expect(deliverTx.retryable).toBe(false)

      const checkTx = classifyError(
        new VaultError(
          VaultErrorCode.BroadcastFailed,
          'Failed to broadcast transaction on Cosmos: Broadcasting transaction failed with code 5 (codespace: sdk). Log: insufficient funds'
        )
      )
      expect(checkTx.retryable).toBe(true)
    })

    // Chain identity is resolved from the SDK wrapper on the error's own message, never
    // from wrapped payload text. A Solana program controls its own log text and it is
    // folded into the broadcast message; a program log echoing the cosmjs DeliverTx
    // skeleton must NOT be classified as a (non-retryable) Cosmos DeliverTx failure and
    // strand a genuinely-retryable Solana error.
    it('does not let a Solana program log spoof the Cosmos DeliverTx marker', () => {
      const spoof = new VaultError(
        VaultErrorCode.BroadcastFailed,
        `Failed to broadcast transaction on Solana: Simulation failed. Logs: ["Program log: Error when broadcasting tx ${HASH} at height 1. Code: 5; Raw log: gotcha"]`
      )
      const result = classifyError(spoof)
      // Solana has no permanent match for this text → stays retryable, not exit-4 stranded.
      expect(result.retryable).toBe(true)
      expect(result.code).toBe('EXTERNAL_SERVICE')
    })

    // A hash of the wrong shape (not 64 hex) is not a genuine cosmjs DeliverTx message;
    // the marker must not fire on it.
    it('requires a full 64-hex Cosmos hash before treating it as a DeliverTx failure', () => {
      const result = classifyError(deliverTxError('Cosmos', 'DEADBEEF', 5, 'insufficient funds'))
      expect(result.retryable).toBe(true)
    })

    // The committed-tx direction: a DeliverTx code of 0 is a SUCCESS, and cosmjs only
    // throws assertIsDeliverTxSuccess on code !== 0 — so a `Code: 0` message never reaches
    // the classifier in practice. But the `[1-9]\d*` nonzero-code anchor must hold: if it
    // were ever loosened to `\d+`, a success-shaped message would be mis-flagged as a
    // non-retryable on-chain failure. A genuinely-committed tx must never be mis-classified.
    it('does not treat a Code: 0 (success-shaped) message as a DeliverTx failure', () => {
      const result = classifyError(deliverTxError('Cosmos', HASH, 0, 'ok'))
      expect(result.retryable).toBe(true)
      expect(result.code).toBe('EXTERNAL_SERVICE')
    })
  })
})
