import {
  Chain,
  type ChainKind,
  getChainKind,
  StorageError,
  type SwapErrorDetails,
  toCosmosSequenceMismatchError,
  VaultError,
  VaultErrorCode,
  VaultImportError,
  VaultImportErrorCode,
} from '@vultisig/sdk'

import { matchCosmosDeliverTxFailure } from './cosmosDeliverTx'

// Typed exit codes for machine-readable error handling
// Enables agents to distinguish error types programmatically

export enum ExitCode {
  SUCCESS = 0,
  USAGE = 1,
  AUTH_REQUIRED = 2,
  NETWORK = 3,
  INVALID_INPUT = 4,
  RESOURCE_NOT_FOUND = 5,
  EXTERNAL_SERVICE = 6,
  UNKNOWN = 7,
  // Broadcast succeeded on-chain but the post-broadcast acknowledgement/report
  // back to the backend failed. The emitted tx hash IS VALID — do NOT blindly
  // retry (that risks a double-spend); track/confirm the hash instead.
  ACK_FAILED = 8,
  // A signing attempt was refused by the local broadcast-journal duplicate guard
  // (an identical intent was broadcast recently and hasn't definitively failed,
  // or a sibling process holds the reservation). NOTHING was broadcast. Distinct
  // from generic invalid input (4) so `$?` alone can branch the fund-safety
  // refusal. Retry with --force to override. See broadcastJournal.ts.
  DUPLICATE_BROADCAST = 9,
  // `agent ask` only: the backend deliberately BLOCKED the requested action via a
  // fund-safety guardrail (turn_outcome kind='blocked'). The turn completed but the
  // action did not happen and won't on retry without changing the request. Distinct
  // from a generic error (1) so a headless caller can branch a safety block from a
  // transient failure. Requires a backend that emits data-turn_outcome (a2a-02).
  AGENT_TURN_BLOCKED = 10,
  // `agent ask` only: the model REFUSED or asked a clarifying question with no
  // actionable result (turn_outcome kind='refusal'). Not an error and not a safety
  // block — the caller likely needs to refine the prompt. Requires a backend that
  // emits data-turn_outcome (a2a-02).
  AGENT_TURN_REFUSAL = 11,
  // An interactive confirmation/input was required but the session is
  // non-interactive (a piped/redirected stdout, or --non-interactive/--ci). NOTHING
  // was signed or broadcast. Distinct from generic UNKNOWN (7) so a headless caller
  // can branch "needs --yes/--confirm or a required flag" from an unexpected crash.
  CONFIRMATION_REQUIRED = 12,
  // `agent ask` only: at least one transaction was submitted on-chain, but a
  // later backend/stream outcome means the overall request may be incomplete.
  // This is a non-retryable partial success: inspect the emitted hashes before
  // deciding how to continue, and never blindly replay the original request.
  BROADCAST_COMMITTED = 13,
  // The backend already accepted this exact keyed agent turn. The duplicate
  // request did not execute or consume credits; inspect the conversation for
  // the first attempt's persisted result before starting a fresh attempt.
  IDEMPOTENT_TURN_DUPLICATE = 14,
  // The command needs an active vault and there isn't one selected. This is an
  // expected, actionable state (create/import/switch), NOT a failure — distinct
  // from UNKNOWN (7) so a headless caller can tell "you have no vault yet" from
  // "something broke". Vaults may well exist; none is selected.
  NO_ACTIVE_VAULT = 15,
  // On-disk CLI/vault state is present but unparseable (truncated or hand-edited
  // JSON). Retrying cannot help and no amount of waiting fixes it — the state must
  // be repaired or re-imported from a .vult backup. Distinct from UNKNOWN (7) so a
  // headless caller can stop retrying and surface a recovery path.
  CORRUPT_STATE = 16,
}

export const EXIT_CODE_DESCRIPTIONS: Record<ExitCode, string> = {
  [ExitCode.SUCCESS]: 'Success',
  [ExitCode.USAGE]: 'Usage error (bad arguments, unknown command)',
  [ExitCode.AUTH_REQUIRED]: 'Authentication required',
  [ExitCode.NETWORK]: 'Network error (retryable)',
  [ExitCode.INVALID_INPUT]: 'Invalid input (bad chain, address, amount)',
  [ExitCode.RESOURCE_NOT_FOUND]: 'Resource not found (token, route)',
  [ExitCode.EXTERNAL_SERVICE]: 'External service error (retryable)',
  [ExitCode.UNKNOWN]: 'Unknown/unexpected error',
  [ExitCode.ACK_FAILED]: 'Broadcast succeeded but post-broadcast report failed — hash is valid, do NOT retry',
  [ExitCode.DUPLICATE_BROADCAST]: 'Duplicate broadcast refused (nothing sent) — retry with --force to override',
  [ExitCode.AGENT_TURN_BLOCKED]: 'agent ask: a fund-safety guardrail blocked the requested action',
  [ExitCode.AGENT_TURN_REFUSAL]: 'agent ask: the model refused or asked a clarifying question (no action taken)',
  [ExitCode.CONFIRMATION_REQUIRED]:
    'Interactive confirmation/input required but the session is non-interactive — pass --yes/--confirm or the required flag',
  [ExitCode.BROADCAST_COMMITTED]:
    'agent ask: transaction broadcast but the overall request may be incomplete — inspect the hash, do NOT blindly retry',
  [ExitCode.IDEMPOTENT_TURN_DUPLICATE]:
    'agent ask: duplicate keyed turn rejected — inspect the conversation for the original result',
  [ExitCode.NO_ACTIVE_VAULT]: 'No active vault selected — create, import, or switch to one',
  [ExitCode.CORRUPT_STATE]: 'Stored state is unreadable — repair it or re-import the vault from a .vult backup',
}

export abstract class VsigError extends Error {
  abstract readonly exitCode: ExitCode
  abstract readonly code: string
  readonly hint?: string
  readonly suggestions?: string[]
  readonly context?: Record<string, string>
  readonly retryable: boolean = false

  constructor(message: string, hint?: string, suggestions?: string[], context?: Record<string, string>) {
    super(message)
    this.name = this.constructor.name
    this.hint = hint
    this.suggestions = suggestions
    this.context = context
  }
}

export class UsageError extends VsigError {
  readonly exitCode = ExitCode.USAGE
  readonly code = 'USAGE_ERROR'

  constructor(message: string, hint?: string, suggestions?: string[]) {
    super(message, hint, suggestions)
  }
}

export class AuthRequiredError extends VsigError {
  readonly exitCode = ExitCode.AUTH_REQUIRED
  readonly code = 'AUTH_REQUIRED'

  constructor(message?: string, hint = 'Ensure your vault is unlocked', suggestions = ['vsig vaults', 'vsig create']) {
    super(message ?? 'Authentication required. Set up vault credentials.', hint, suggestions)
  }
}

export class NetworkError extends VsigError {
  readonly exitCode = ExitCode.NETWORK
  readonly code = 'NETWORK_ERROR'
  override readonly retryable = true

  constructor(message: string, hint?: string, suggestions?: string[]) {
    super(message, hint, suggestions)
  }
}

export class InvalidChainError extends VsigError {
  readonly exitCode = ExitCode.INVALID_INPUT
  readonly code = 'INVALID_CHAIN'

  constructor(message: string, hint?: string, suggestions?: string[], context?: Record<string, string>) {
    super(message, hint, suggestions, context)
  }
}

export class InvalidAddressError extends VsigError {
  readonly exitCode = ExitCode.INVALID_INPUT
  readonly code = 'INVALID_ADDRESS'

  constructor(message: string, hint?: string, suggestions?: string[], context?: Record<string, string>) {
    super(message, hint, suggestions, context)
  }
}

export class InvalidInputError extends VsigError {
  readonly exitCode = ExitCode.INVALID_INPUT
  readonly code = 'INVALID_INPUT'

  constructor(message: string, hint?: string, suggestions?: string[], context?: Record<string, string>) {
    super(message, hint, suggestions, context)
  }
}

/** A transaction hash whose shape is invalid for the selected chain. */
export class InvalidTxHashError extends VsigError {
  readonly exitCode = ExitCode.INVALID_INPUT
  readonly code = 'INVALID_HASH'

  constructor(message: string, hint?: string, suggestions?: string[], context?: Record<string, string>) {
    super(message, hint, suggestions, context)
  }
}

export class InsufficientBalanceError extends VsigError {
  readonly exitCode = ExitCode.INVALID_INPUT
  readonly code = 'INSUFFICIENT_BALANCE'

  constructor(message: string, hint?: string, suggestions?: string[], context?: Record<string, string>) {
    super(message, hint, suggestions, context)
  }
}

export class NoRouteError extends VsigError {
  readonly exitCode = ExitCode.RESOURCE_NOT_FOUND
  readonly code = 'NO_ROUTE'

  constructor(message: string, hint?: string, suggestions?: string[], context?: Record<string, string>) {
    super(message, hint, suggestions, context)
  }
}

export class TokenNotFoundError extends VsigError {
  readonly exitCode = ExitCode.RESOURCE_NOT_FOUND
  readonly code = 'TOKEN_NOT_FOUND'

  constructor(message: string, hint?: string, suggestions?: string[], context?: Record<string, string>) {
    super(message, hint, suggestions, context)
  }
}

export class TxNotFoundError extends VsigError {
  readonly exitCode = ExitCode.RESOURCE_NOT_FOUND
  readonly code = 'TX_NOT_FOUND'

  constructor(message: string, hint?: string, suggestions?: string[], context?: Record<string, string>) {
    super(message, hint, suggestions, context)
  }
}

export class VaultNotFoundError extends VsigError {
  readonly exitCode = ExitCode.RESOURCE_NOT_FOUND
  readonly code = 'VAULT_NOT_FOUND'

  constructor(message: string, hint?: string, suggestions?: string[], context?: Record<string, string>) {
    super(message, hint, suggestions, context)
  }
}

// A bounded status poll gave up while the tx was still (plausibly) in-flight.
// Retryable: the tx may confirm later, so re-checking / waiting longer is valid —
// distinct from TxNotFoundError, where the node affirmatively has no record.
export class TxStatusTimeoutError extends VsigError {
  readonly exitCode = ExitCode.NETWORK
  readonly code = 'TX_STATUS_TIMEOUT'
  override readonly retryable = true

  constructor(message: string, hint?: string, suggestions?: string[], context?: Record<string, string>) {
    super(message, hint, suggestions, context)
  }
}

export class ExternalServiceError extends VsigError {
  readonly exitCode = ExitCode.EXTERNAL_SERVICE
  readonly code = 'EXTERNAL_SERVICE'
  override readonly retryable = true

  constructor(message: string, hint?: string, suggestions?: string[]) {
    super(message, hint, suggestions)
  }
}

export class PricingUnavailableError extends VsigError {
  readonly exitCode = ExitCode.EXTERNAL_SERVICE
  readonly code = 'PRICING_UNAVAILABLE'
  override readonly retryable = true

  constructor(message: string, hint?: string, suggestions?: string[]) {
    super(message, hint, suggestions)
  }
}

export class ConfirmationRequiredError extends VsigError {
  readonly exitCode = ExitCode.CONFIRMATION_REQUIRED
  readonly code = 'CONFIRMATION_REQUIRED'

  constructor(message: string, hint?: string, suggestions?: string[]) {
    super(message, hint, suggestions)
  }
}

/** The backend already accepted the same idempotency-keyed agent turn (same key,
 *  same body). The first attempt's result IS persisted — the caller should read
 *  it, not replay the request. */
export class IdempotentTurnDuplicateError extends VsigError {
  readonly exitCode = ExitCode.IDEMPOTENT_TURN_DUPLICATE
  readonly code = 'IDEMPOTENT_TURN_DUPLICATE'

  constructor(message: string, conversationId?: string, firstRequestAt?: string) {
    super(
      message,
      'The duplicate did not execute; inspect the conversation for the first attempt result',
      ['Retry only as a new user-initiated attempt'],
      keyedTurnContext(conversationId, firstRequestAt)
    )
  }
}

/** The idempotency key was already used for a DIFFERENT request body. Unlike a
 *  duplicate, THIS operation never ran and nothing was persisted for it — the
 *  claim belongs to another request, so there is no "original result" to inspect.
 *  A caller protocol bug (the CLI mints a fresh key per attempt), hence
 *  INVALID_INPUT: the request was malformed and nothing happened. */
export class IdempotencyKeyReusedError extends VsigError {
  readonly exitCode = ExitCode.INVALID_INPUT
  readonly code = 'IDEMPOTENCY_KEY_REUSED'

  constructor(message: string, conversationId?: string, firstRequestAt?: string) {
    super(
      message,
      'This request did NOT execute; the key is bound to a different request body, so no result was persisted for it',
      ['Retry this operation with a fresh idempotency key'],
      keyedTurnContext(conversationId, firstRequestAt)
    )
  }
}

/** Shared context for the keyed-turn 409s. `first_request_at` locates the claim
 *  that won the key — without it, "inspect the conversation" has no anchor. */
function keyedTurnContext(conversationId?: string, firstRequestAt?: string): Record<string, string> | undefined {
  const context: Record<string, string> = {}
  if (conversationId) context.conversationId = conversationId
  if (firstRequestAt) context.firstRequestAt = firstRequestAt
  return Object.keys(context).length > 0 ? context : undefined
}

/** A command needs an active vault and none is selected. Expected and actionable —
 *  vaults may exist, none is current. */
export class NoActiveVaultError extends VsigError {
  readonly exitCode = ExitCode.NO_ACTIVE_VAULT
  readonly code = 'NO_ACTIVE_VAULT'

  constructor(message?: string) {
    super(
      message ?? 'No active vault. Create or import a vault first.',
      'Select an existing vault with "vultisig switch <id>", or create/import one',
      ['vultisig vaults', 'vultisig switch <id>', 'vultisig create', 'vultisig import <file.vult>']
    )
  }
}

/** Stored state exists but is unparseable. Not retryable: the bytes on disk are
 *  broken, so the caller needs a repair/re-import path rather than another attempt. */
export class CorruptStateError extends VsigError {
  readonly exitCode = ExitCode.CORRUPT_STATE
  readonly code = 'CORRUPT_STATE'

  constructor(message: string, context?: Record<string, string>) {
    super(
      message,
      'The stored file is present but unreadable — it was likely truncated or hand-edited',
      ['Re-import the vault from its .vult backup: vultisig import <file.vult>', 'vultisig vaults'],
      context
    )
  }
}

export class UnknownError extends VsigError {
  readonly exitCode = ExitCode.UNKNOWN
  readonly code = 'UNKNOWN_ERROR'

  constructor(message: string) {
    super(message)
  }
}

/**
 * The local broadcast-journal refused to sign because an identical intent was
 * broadcast recently (and hasn't definitively failed) or a sibling process holds
 * the reservation. NOTHING was broadcast. Maps the journal's
 * `DuplicateBroadcastError` / `ConcurrentBroadcastError` (both carry
 * `code === 'DUPLICATE_BROADCAST'`) onto the dedicated exit code 9 so a headless
 * caller can branch the fund-safety refusal on `$?` alone. Retry with `--force`.
 */
export class DuplicateBroadcastRefusedError extends VsigError {
  readonly exitCode = ExitCode.DUPLICATE_BROADCAST
  readonly code = 'DUPLICATE_BROADCAST'

  constructor(message: string) {
    super(message, 'An identical transaction was broadcast recently and has not definitively failed', [
      'Check its status with: vsig tx-status',
      'Re-broadcast anyway with: --force',
    ])
  }
}

const EVM_PERMANENT_BROADCAST_INPUT_RE =
  /failed to decode signed transaction|could not decode (?:signed )?transaction|invalid raw transaction|invalid transaction encoding|invalid (?:transaction )?signature|invalid sender|invalid rlp|rlp:|unsupported transaction type/i

// Blockchair is the only UTXO broadcast backend on both the signed resolver and the
// raw path, and it does NOT preserve bitcoind's numeric reject code: it reformats the
// node's reply as `Invalid transaction. Error: <reason>` and drops the code entirely.
// (Probed 2026-07-17 against api.blockchair.com/bitcoin/push/transaction: an undecodable
// payload returns "Invalid transaction. Error: TX decode failed. Make sure the tx has at
// least one input." — no code, no "RPC error" prefix.) So only the reason text is
// matchable here.
//
// Deliberately limited to the one reason we have actually observed. bitcoind's -26
// ("rejected by network rules") is a bucket, not a verdict: it also covers `non-final`
// (locktime not yet reached), `too-long-mempool-chain`, and `min relay fee not met`,
// where the identical signed bytes succeed later. Matching the bucket would strand those.
// Extending this list requires a captured Blockchair response for the reason — not a
// guess at bitcoind's wording, which never reaches us verbatim.
const UTXO_PERMANENT_BROADCAST_INPUT_RE = /\bTX decode failed\b/i

const SOLANA_PERMANENT_BROADCAST_INPUT_RE =
  /failed to deserialize(?: transaction)?|failed to sanitize|(?:transaction )?signature verification (?:failed|failure)|non-base58 character|invalid base58/i

// The local required-fields guard (RawBroadcastService) is always permanent —
// it never carries an RPC status, so it's checked independently of the status gate below.
const SUI_REQUIRED_FIELDS_GUARD_RE = /Sui broadcast requires JSON with "unsignedTx" and "signature" fields/i

// Sui is retiring JSON-RPC, so broadcasts now go over gRPC and the rejection signal changed
// shape twice over:
//
//  - `err.code` is the grpc-status NAME (a string) — `@protobuf-ts` surfaces the
//    grpc-status/grpc-message trailer pair as an `RpcError`. The old numeric -32002
//    ("TransactionExecutionClientError") gate can never match again, and a dead gate here
//    is not fail-safe: it silently reclassifies every permanent rejection as retryable, so
//    the CLI would re-broadcast bytes that can never land.
//  - the message arrives PERCENT-ENCODED. grpc-web escapes the trailer, so the wire text
//    reads `invalid%20signature:%20...` and a regex with literal spaces never matches.
//
// INVALID_ARGUMENT is Sui's status for a request the node rejected at (or before)
// conversion. It is still a bucket, so keep the original discipline: pair the status with
// a recognized message, leaving anything unidentified retryable. Ambiguity staying
// retryable is the safe side — a false permanent verdict strands a user.
const SUI_PERMANENT_GRPC_STATUS = 'INVALID_ARGUMENT'

// Every alternative below is a message this repo has actually captured from mainnet
// (`fullnode.mainnet.sui.io`), not a guess at the node's wording:
//   executeTransaction, malformed signature  -> "invalid signature: error converting from
//                                               protobuf: field: bcs reason: FIELD_INVALID
//                                               description: missing signature scheme flag"
//   executeTransaction, no signatures        -> "Invalid user signature: Expect 1 signer
//                                               signatures but got 0"
//   executeTransaction, malformed tx bytes   -> "invalid transaction: error converting from
//                                               protobuf: field: bcs reason: FIELD_INVALID ..."
// All three are intrinsic to the bytes being sent — no retry or wait makes them valid.
const SUI_PERMANENT_EXECUTION_MESSAGE_RE =
  /invalid (?:user )?signature|signature verification (?:failed|failure)|malformed transaction|invalid transaction(?: (?:data|bytes))?\b/i

// grpc-web percent-encodes the grpc-message trailer. Match against BOTH forms so a
// decodable message is understood and a plain (or malformed-escape) one still works.
const decodeRpcDetails = (details: string): string => {
  try {
    return decodeURIComponent(details)
  } catch {
    return details
  }
}

// Cosmos SDK RootCodespace error codes (codespace "sdk") whose rejection is intrinsic
// to THIS signed tx — the fault is in the bytes themselves, so no amount of retrying or
// waiting makes them valid. See
// https://github.com/cosmos/cosmos-sdk/blob/main/types/errors/errors.go.
//
// The line is bytes-intrinsic vs state-dependent, and it matters: a CheckTx rejection
// does NOT increment the account sequence, so a tx rejected on mutable chain state stays
// replayable verbatim once that state changes. Codes excluded for that reason —
// 5 "insufficient funds" (fund the account and the identical bytes land), 13
// "insufficient fee" (min-gas-prices is node-local config; another node accepts the same
// bytes), 9 "unknown address" (the account materializes on first receipt) — are
// recoverable and must stay retryable. Code 32 "incorrect account sequence" is handled
// separately and direction-aware above: a future sequence can become valid after its
// predecessor lands, while an already-consumed stale sequence requires rebuilding and
// re-signing.
//
// Any other codespace, any unlisted code, or a code/message mismatch falls through to
// retryable.
const COSMOS_PERMANENT_SDK_CODES: Partial<Record<number, RegExp>> = {
  2: /tx parse error/i,
  4: /unauthorized|signature verification failed/i,
  6: /unknown request/i,
  7: /invalid address/i,
  8: /invalid pubkey/i,
  10: /invalid coins/i,
  12: /memo too large/i,
  14: /maximum number of signatures exceeded/i,
  15: /no signatures supplied/i,
  18: /invalid request/i,
  21: /tx too large/i,
}

const COSMOS_BROADCAST_FAILURE_RE = /broadcasting transaction failed with code (\d+) \(codespace: (\w+)\)\. log: (.+)/i

function isCosmosPermanentBroadcastInput(details: string): boolean {
  const match = details.match(COSMOS_BROADCAST_FAILURE_RE)
  if (!match) return false
  const [, codeText, codespace, log] = match
  if (codespace.toLowerCase() !== 'sdk') return false
  const canonicalMessage = COSMOS_PERMANENT_SDK_CODES[Number(codeText)]
  return canonicalMessage ? canonicalMessage.test(log) : false
}

type PermanentBroadcastInputClassifier = (err: VaultError, details: string) => boolean

const permanentBroadcastInputClassifiers: Partial<Record<ChainKind, PermanentBroadcastInputClassifier>> = {
  evm: (_err, details) => EVM_PERMANENT_BROADCAST_INPUT_RE.test(details),
  utxo: (_err, details) => UTXO_PERMANENT_BROADCAST_INPUT_RE.test(details),
  solana: (_err, details) => SOLANA_PERMANENT_BROADCAST_INPUT_RE.test(details),
  sui: (err, details) => {
    if (SUI_REQUIRED_FIELDS_GUARD_RE.test(details)) return true
    const rpcCode = (err.originalError as (Error & { code?: unknown }) | undefined)?.code
    if (rpcCode !== SUI_PERMANENT_GRPC_STATUS) return false
    return (
      SUI_PERMANENT_EXECUTION_MESSAGE_RE.test(details) ||
      SUI_PERMANENT_EXECUTION_MESSAGE_RE.test(decodeRpcDetails(details))
    )
  },
  cosmos: (_err, details) => isCosmosPermanentBroadcastInput(details),
}

// Matches only the SDK's own wrapper phrasing (BroadcastService / RawBroadcastService),
// and only its FIRST occurrence, which is always the genuine outermost wrapper.
// Both matter: chain-labelled text can also appear DOWNSTREAM inside the wrapped payload
// — Solana folds program logs into the message, and a program controls its own `msg!`
// text — so a bare " on <chain>:" scan over the whole string lets foreign text pick the
// classifier family.
const BROADCAST_CHAIN_WRAPPER_RE = /failed to broadcast (?:raw )?transaction on (.+?):/i

function getBroadcastErrorChain(message: string): Chain | undefined {
  const wrappedChain = message.match(BROADCAST_CHAIN_WRAPPER_RE)?.[1]?.toLowerCase()
  if (wrappedChain) {
    return Object.values(Chain).find(chain => chain.toLowerCase() === wrappedChain)
  }

  // RawBroadcastService deliberately rethrows its local required-fields
  // VaultError without the standard "on <chain>:" wrapper.
  if (/^sui broadcast /i.test(message)) return Chain.Sui

  return undefined
}

function isPermanentBroadcastInputError(err: VaultError): boolean {
  const details = `${err.message}\n${err.originalError?.message ?? ''}`
  // Chain identity comes from the wrapper on the error's OWN message, never from the
  // wrapped originalError text.
  const chain = getBroadcastErrorChain(err.message)

  if (chain) {
    const classifier = permanentBroadcastInputClassifiers[getChainKind(chain)]
    if (classifier) return classifier(err, details)

    return false
  }

  // Preserve the pre-existing EVM classification for older/hand-built errors
  // that lack the SDK's standard chain wrapper. For every new family predicate,
  // ambiguity intentionally stays retryable: a false non-retryable result can
  // strand a user, while a false retryable result is additionally constrained
  // by broadcast-journal dedupe and the exit 9/13 fund-safety semantics.
  return EVM_PERMANENT_BROADCAST_INPUT_RE.test(details)
}

// The SDK words a bad receiver differently depending on which layer rejects it:
// VaultBase throws VaultError(InvalidConfig, "Invalid receiver address for chain
// X: …") while the vault-free prep helpers throw a plain Error carrying the same
// text. Both must land on INVALID_ADDRESS/4, so both classifier paths share this.
const INVALID_ADDRESS_RE = /invalid (?:receiver |recipient |destination )?address|bad address|malformed address/i

function invalidAddressError(message: string): InvalidAddressError {
  // The SDK may append " (EIP-55 checksum mismatch: …)" to the receiver; context.address carries only the receiver.
  const receiverMatch = message.match(
    /invalid receiver address(?: format)? for chain [^:]+:\s*(.+?)(?:\s*\(EIP-55 checksum mismatch:[^)]*\))?$/i
  )
  const fallbackMatch = message.match(/(0x[a-fA-F0-9]+|bc1[a-z0-9]+|[13][a-km-zA-HJ-NP-Z1-9]+)/i)
  const address = receiverMatch?.[1]?.trim() || fallbackMatch?.[1]
  return new InvalidAddressError(message, undefined, undefined, address ? { address } : undefined)
}

function wrongPasswordError(): AuthRequiredError {
  return new AuthRequiredError(
    'Wrong vault password, or the vault data is corrupted',
    'Check the password and try again; if it is correct, re-import the vault from a backup',
    []
  )
}

function classifyKnownInputShape(err: Error): InvalidInputError | undefined {
  const seen = new Set<Error>()
  let current: Error | undefined = err

  while (current && !seen.has(current)) {
    seen.add(current)
    const message = current.message

    if (/^(?:Failed to prepare send transaction:\s*)?XRP destination \S+ requires a DestinationTag/i.test(message)) {
      return new InvalidInputError(err.message, 'Pass --destination-tag <tag>')
    }

    // Anchored to the SDK's own error shape (tokenRef.ts), optionally behind the prepare wrapper, so a RECEIVER that
    // happens to contain this text is still classified as INVALID_ADDRESS by the address path below.
    const tokenNotFoundMatch = message.match(
      /^(?:Failed to prepare send transaction:\s*)?Token\s+"[^"]+"\s+not found on\s+([^.]+)\.\s/i
    )
    if (tokenNotFoundMatch) {
      const chain = tokenNotFoundMatch[1].trim()
      return new InvalidInputError(err.message, `Run "vultisig tokens ${chain} --add <address>" to track it`)
    }

    const originalError = (current as Error & { originalError?: unknown }).originalError
    current = originalError instanceof Error ? originalError : undefined
  }

  return undefined
}

function invalidAmountError(err: VaultError): InvalidInputError {
  const details = (err.originalError as { details?: SwapErrorDetails } | undefined)?.details
  if (!details?.minAmountInHuman) return new InvalidInputError(err.message)

  const context: Record<string, string> = { minimum: details.minAmountInHuman }
  if (details.ticker) context.ticker = details.ticker
  if (details.minAmountInBaseUnits) context.minimumBaseUnits = details.minAmountInBaseUnits

  const ticker = details.ticker ? ` ${details.ticker}` : ''
  return new InvalidInputError(
    err.message,
    `Increase the amount to at least ~${details.minAmountInHuman}${ticker}`,
    undefined,
    context
  )
}

function classifyVaultError(err: VaultError): VsigError {
  // BalanceFetchFailed is a wrapper code — the real cause may be invalid input
  // (e.g. unknown chain). Unwrap originalError so we don't mis-tag validation
  // errors as retryable network errors.
  if (err.code === VaultErrorCode.BalanceFetchFailed && err.originalError) {
    const inner = classifyError(err.originalError)
    if (!(inner instanceof UnknownError)) return inner
  }

  switch (err.code) {
    case VaultErrorCode.UnsupportedChain:
    case VaultErrorCode.ChainNotSupported:
      return new InvalidChainError(err.message)
    case VaultErrorCode.NetworkError:
    case VaultErrorCode.BalanceFetchFailed:
    case VaultErrorCode.Timeout:
      return new NetworkError(err.message)
    case VaultErrorCode.InvalidAmount:
      return invalidAmountError(err)
    case VaultErrorCode.AddressDerivationFailed:
      if (/ml-?dsa/i.test(err.originalError?.message ?? '')) {
        return new InvalidInputError(
          err.message,
          'This vault has no ML-DSA-65 key. On a fast vault, run "vultisig add-mldsa --email <email>" to add one.'
        )
      }
      return new UnknownError(err.message)
    case VaultErrorCode.InvalidConfig: {
      const knownInput = classifyKnownInputShape(err)
      if (knownInput) return knownInput

      // SDK overloads InvalidConfig for "Unknown chain" — detect and reclassify
      // so agents get INVALID_INPUT / non-retryable instead of generic USAGE.
      const lowerMsg = err.message.toLowerCase()
      if (
        lowerMsg.includes('unknown chain') ||
        lowerMsg.includes('unsupported chain') ||
        lowerMsg.includes('chain not supported')
      ) {
        const chainMatch = err.message.match(/chain[:\s]*"([^"]+)"/i)
        return new InvalidChainError(
          err.message,
          undefined,
          undefined,
          chainMatch ? { chain: chainMatch[1] } : undefined
        )
      }
      // InvalidConfig is also the SDK's slot for a bad receiver (VaultBase.ts:1051).
      // Without this, `send` fell to the UsageError default (exit 1) while
      // `address-book` reported the same class as INVALID_ADDRESS (4) — the
      // documented code. Unify on 4.
      if (INVALID_ADDRESS_RE.test(lowerMsg)) return invalidAddressError(err.message)
      if (lowerMsg.includes('failed to unlock vault') || lowerMsg.includes('invalid password')) {
        return wrongPasswordError()
      }
      return new UsageError(err.message)
    }
    case VaultErrorCode.VaultNotFound:
      return new VaultNotFoundError(err.message)
    case VaultErrorCode.UnsupportedToken:
      return new TokenNotFoundError(err.message)
    case VaultErrorCode.BroadcastFailed: {
      // A Cosmos DeliverTx failure — the tx was INCLUDED in a block and then failed
      // execution (code !== 0: out-of-gas, a wasm revert, a THORChain/Maya deposit-handler
      // rejection) — is checked FIRST, separately from the CheckTx / encoding permanent
      // path below, and classified non-retryable. Unlike a CheckTx rejection (which never
      // touched the chain, so the identical bytes stay replayable — #1355 keeps those
      // retryable), a DeliverTx failure has an authoritative on-chain result to inspect.
      //
      // Chain identity comes from the SDK wrapper on the error's OWN message (mirrors
      // isPermanentBroadcastInputError / #1355), never from wrapped payload text — a
      // Solana program folds program-controlled logs into the message and could otherwise
      // spoof the DeliverTx skeleton and strand a genuinely-retryable error here.
      const broadcastChain = getBroadcastErrorChain(err.message)
      const isCosmosBroadcast = broadcastChain !== undefined && getChainKind(broadcastChain) === 'cosmos'
      const sequenceMismatch = isCosmosBroadcast ? toCosmosSequenceMismatchError(err) : undefined
      if (sequenceMismatch?.recovery === 'resign') {
        return new InvalidInputError(
          err.message,
          'The account sequence changed after this transaction was prepared. Rebuild the transaction with the latest sequence and start a new signing ceremony; retrying the same signed bytes cannot succeed.'
        )
      }
      if (sequenceMismatch?.recovery === 'wait') {
        return new ExternalServiceError(
          err.message,
          'This transaction uses a future account sequence. Wait for the preceding transaction to be accepted before retrying these signed bytes.',
          ['If the chain advances past this sequence, rebuild the transaction and start a new signing ceremony']
        )
      }
      if (isCosmosBroadcast && matchCosmosDeliverTxFailure(err.message)) {
        // Deliberately does NOT assert "sequence consumed / gas spent" as universal fact:
        // an ANTE-stage failure (e.g. code 5 when the fee can't be deducted because the
        // account was drained after CheckTx) aborts before IncrementSequenceDecorator, so
        // the sequence is NOT consumed there and the identical bytes could land once funded.
        // The honest, stage-agnostic guidance holds either way: the on-chain result is
        // authoritative — inspect it, and rebuild rather than blindly re-broadcasting.
        return new InvalidInputError(
          err.message,
          'This transaction was included on-chain and its execution failed (non-zero DeliverTx code). ' +
            'The on-chain result is authoritative — inspect it using the transaction hash in the message. ' +
            'Do not blindly re-broadcast the identical signed bytes; if you retry, resolve the underlying cause ' +
            '(e.g. fund the account, adjust gas/slippage) and rebuild the transaction first.'
        )
      }
      if (isPermanentBroadcastInputError(err)) {
        return new InvalidInputError(err.message, 'Check the signed transaction encoding and signature')
      }
      return new ExternalServiceError(err.message, 'Broadcast failed — the node may be temporarily unavailable', [
        'Retry the transaction',
      ])
    }
    case VaultErrorCode.GasEstimationFailed:
      return new InvalidInputError(err.message, 'Gas estimation failed — check balance and transaction params')
    case VaultErrorCode.SigningFailed:
      if (/must be 32 bytes|expected 32 bytes|non-32-byte/i.test(err.message)) {
        return new InvalidInputError(err.message)
      }
      return new UnknownError(err.message)
    default:
      return new UnknownError(err.message)
  }
}

/**
 * A StorageError means "the read/write itself failed", which covers both broken
 * bytes and ordinary IO trouble. Only the former is CORRUPT_STATE: retrying an
 * unparseable file is futile, whereas a permission/IO error may well clear. The
 * node/RN/extension backends all wrap the underlying failure as `cause`, so a
 * JSON.parse SyntaxError there is the positive signal that the stored value is
 * genuinely malformed. Anything else deliberately falls through to the existing
 * classification rather than being mislabelled unrecoverable.
 */
function corruptStateErrorFrom(err: StorageError): CorruptStateError | undefined {
  if (!(err.cause instanceof SyntaxError)) return undefined
  const keyMatch = err.message.match(/key "([^"]+)"/)
  return new CorruptStateError(err.message, keyMatch ? { key: keyMatch[1] } : undefined)
}

export function classifyError(err: Error): VsigError {
  if (err instanceof VsigError) return err

  if (err instanceof StorageError) {
    const corrupt = corruptStateErrorFrom(err)
    if (corrupt) return corrupt
  }

  // The journal's duplicate/concurrent refusals aren't VaultErrors — they carry
  // a stable `code === 'DUPLICATE_BROADCAST'`. Map them to exit 9 before the
  // generic classification below (which would otherwise fall through to
  // UNKNOWN/7 and lose the fund-safety signal).
  if ((err as { code?: unknown }).code === 'DUPLICATE_BROADCAST') {
    return new DuplicateBroadcastRefusedError(err.message)
  }

  if (err instanceof VaultError) return classifyVaultError(err)

  if (err instanceof VaultImportError) {
    switch (err.code) {
      case VaultImportErrorCode.PASSWORD_REQUIRED:
        return new AuthRequiredError(err.message)
      case VaultImportErrorCode.INVALID_PASSWORD:
        return wrongPasswordError()
      case VaultImportErrorCode.INVALID_FILE_FORMAT:
      case VaultImportErrorCode.CORRUPTED_DATA:
      case VaultImportErrorCode.UNSUPPORTED_FORMAT:
      case VaultImportErrorCode.INCOMPATIBLE_VAULT:
        return new InvalidInputError(err.message)
      case VaultImportErrorCode.DUPLICATE_VAULT:
        return new UsageError('Vault already exists. Re-run the import with --replace to replace a compatible share.')
      case VaultImportErrorCode.STALE_SHARE:
        return new UsageError('Import refused: this backup contains a stale or different local vault share.')
      case VaultImportErrorCode.OTHER_DEVICE_SHARE:
        return new UsageError('Import refused: this backup belongs to another device in the same vault.')
      case VaultImportErrorCode.EXISTING_VAULT_PASSWORD_REQUIRED:
        return new AuthRequiredError('Unlock the existing local vault before replacing its share.')
      default:
        return new UsageError(err.message)
    }
  }

  if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
    return new InvalidInputError(err.message, 'Check that the file or directory exists')
  }

  // Best-effort heuristic for errors that escape SDK typing — may misclassify
  const msg = err.message.toLowerCase()
  const knownInput = classifyKnownInputShape(err)
  if (knownInput) return knownInput
  if (msg.includes('no vault found matching') || msg.includes('vault not found')) {
    return new VaultNotFoundError(err.message)
  }
  if (msg.includes('unsupported chain') || msg.includes('invalid chain') || msg.includes('unknown chain')) {
    const chainMatch = err.message.match(/chain[:\s]*"([^"]+)"/i) || err.message.match(/chain[:\s]+(\S+)/i)
    return new InvalidChainError(err.message, undefined, undefined, chainMatch ? { chain: chainMatch[1] } : undefined)
  }
  // Same wording, thrown as a plain Error by the vault-free prep helpers
  // (tools/prep/send.ts:60) rather than wrapped in a VaultError.
  if (INVALID_ADDRESS_RE.test(msg)) return invalidAddressError(err.message)
  if (msg.includes('insufficient') && msg.includes('balance')) {
    return new InsufficientBalanceError(err.message)
  }
  if (
    msg.includes('invalid currency') ||
    msg.includes('invalid amount') ||
    msg.includes('invalid mnemonic') ||
    msg.includes('invalid seedphrase') ||
    msg.includes('must be 32 bytes') ||
    msg.includes('expected 32 bytes') ||
    msg.includes('non-32-byte')
  ) {
    return new InvalidInputError(err.message)
  }
  if (msg.includes('no route') || msg.includes('no swap') || msg.includes('no provider')) {
    return new NoRouteError(err.message)
  }
  if (msg.includes('token not found') || msg.includes('unknown token')) {
    return new TokenNotFoundError(err.message)
  }
  if (msg.includes('pricing') || msg.includes('price unavailable') || msg.includes('price service')) {
    return new PricingUnavailableError(err.message)
  }
  if (
    msg.includes('econnrefused') ||
    msg.includes('etimedout') ||
    msg.includes('enotfound') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('socket hang up') ||
    msg.includes('dns')
  ) {
    return new NetworkError(err.message)
  }
  return new UnknownError(err.message)
}

export type ErrorJson = {
  success: false
  v: number
  error: {
    code: string
    exitCode: number
    message: string
    hint?: string
    suggestions?: string[]
    context?: Record<string, string>
    retryable: boolean
  }
}

export function toErrorJson(err: Error): ErrorJson {
  if (err instanceof VsigError) {
    const json: ErrorJson = {
      success: false,
      v: 1,
      error: {
        code: err.code,
        exitCode: err.exitCode,
        message: err.message,
        hint: err.hint,
        retryable: err.retryable,
      },
    }
    if (err.suggestions?.length) json.error.suggestions = err.suggestions
    if (err.context) json.error.context = err.context
    return json
  }
  return {
    success: false,
    v: 1,
    error: {
      code: 'UNKNOWN_ERROR',
      exitCode: ExitCode.UNKNOWN,
      message: err.message,
      retryable: false,
    },
  }
}
