import { getClaimMessageText } from './computeClaimHashes'

/** Base URL for the QBTC proof service. */
export const defaultProofServiceUrl = 'https://proof-service.qbtc.net'

const proofGenerationTimeoutMs = 300_000

type ProofServiceHealthResponse = {
  status: string
  setup_loaded: boolean
}

/** Checks whether the proof service is healthy and ready. */
export const checkProofServiceHealth = async ({
  baseUrl = defaultProofServiceUrl,
}: { baseUrl?: string } = {}): Promise<boolean> => {
  try {
    const response = await fetch(`${baseUrl}/health`)
    if (!response.ok) return false
    const data: ProofServiceHealthResponse = await response.json()
    return data.status === 'healthy' && data.setup_loaded === true
  } catch {
    return false
  }
}

type UtxoRef = {
  txid: string
  vout: number
}

type GenerateClaimProofInput = {
  /** Base64-encoded 65-byte BIP-137 compact signature. */
  signature: string
  /**
   * The P2PKH or P2WPKH address being claimed, exactly as stored on the
   * UTXOs. It is part of the signed claim message (btcq-org/qbtc#210).
   */
  bitcoinAddress: string
  /** UTXOs to include in the claim. */
  utxos: UtxoRef[]
  /** QBTC bech32 address of the claimer. */
  claimerAddress: string
  /** QBTC chain ID (e.g., "qbtc-1"). */
  chainId: string
  /** Proof service base URL. Defaults to {@link defaultProofServiceUrl}. */
  baseUrl?: string
  /**
   * If true, the proof service signs and broadcasts the resulting
   * `MsgClaimWithProof` itself — using its own pre-funded broadcaster account.
   * Intended for first-time claimers whose own bech32 address doesn't yet
   * exist on chain (so they can't sign a SignDoc the chain will accept).
   * When true, the response carries `tx_hash`.
   *
   * Wired up server-side by [btcq-org/qbtc#158](https://github.com/btcq-org/qbtc/pull/158).
   */
  broadcast?: boolean
}

type GenerateClaimProofResponse = {
  /** Hex-encoded PLONK ZK proof. */
  proof: string
  /**
   * 64-char hex SHA256 of the SEC-compressed BTC pubkey. Required by
   * `MsgClaimWithProof` (proto field 4) since btcq-org/qbtc#148 — the
   * chain runs RIPEMD160 over this natively to bind the proof to the
   * BTC address.
   */
  pub_key_hash_sha256: string
  /** The claim message text the signature covers (echoed back). */
  message_text: string
  /** The Bitcoin address being claimed (echoed back). */
  bitcoin_address: string
  /** UTXOs included in the proof. */
  utxos: UtxoRef[]
  /** QBTC claimer address. */
  claimer_address: string
  /**
   * Set only when the request had `broadcast: true` and the proof service
   * successfully submitted the claim tx on the caller's behalf. The hash
   * matches what `cosmos.tx.v1beta1.BroadcastTxResponse.txhash` would have
   * returned for a self-broadcast.
   */
  tx_hash?: string
}

export type { GenerateClaimProofResponse as ClaimProofResult }

const isHexWithLength = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length === length && /^[0-9a-f]+$/i.test(value)

/** Validates the proof service response matches expected field formats. */
const assertValidClaimProofResponse = (data: GenerateClaimProofResponse): void => {
  if (typeof data.proof !== 'string' || data.proof.length === 0) {
    throw new Error('Invalid proof service response: missing proof')
  }
  if (
    data.proof.length < 200 ||
    data.proof.length > 100_000 ||
    data.proof.length % 2 !== 0 ||
    !/^[0-9a-f]+$/i.test(data.proof)
  ) {
    throw new Error('Invalid proof service response: invalid proof')
  }
  if (!isHexWithLength(data.pub_key_hash_sha256, 64)) {
    throw new Error('Invalid proof service response: invalid pub_key_hash_sha256')
  }
  if (data.tx_hash !== undefined && !isHexWithLength(data.tx_hash, 64)) {
    throw new Error('Invalid proof service response: invalid tx_hash')
  }
}

/**
 * Calls the proof service to generate a PLONK ZK proof for the QBTC claim.
 * This proves BTC address ownership without revealing the private key,
 * public key, or signature.
 *
 * Timeout: up to 300 seconds — proof generation is computationally expensive.
 */
export function generateClaimProof(input: GenerateClaimProofInput & { broadcast: true }): Promise<{ tx_hash: string }>
export function generateClaimProof(
  input: GenerateClaimProofInput & { broadcast?: false }
): Promise<GenerateClaimProofResponse>
export function generateClaimProof(
  input: GenerateClaimProofInput
): Promise<GenerateClaimProofResponse | { tx_hash: string }>
export async function generateClaimProof({
  signature,
  bitcoinAddress,
  utxos,
  claimerAddress,
  chainId,
  baseUrl = defaultProofServiceUrl,
  broadcast,
}: GenerateClaimProofInput): Promise<GenerateClaimProofResponse | { tx_hash: string }> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), proofGenerationTimeoutMs)

  try {
    const response = await fetch(`${baseUrl}/prove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        signature,
        bitcoin_address: bitcoinAddress,
        utxos: utxos.map(({ txid, vout }) => ({ txid, vout })),
        claimer_address: claimerAddress,
        chain_id: chainId,
        ...(broadcast ? { broadcast: true } : {}),
      }),
    })

    if (!response.ok) {
      const text = await response.text()
      throw new Error(`Proof service error (${response.status}): ${text}`)
    }

    const data: unknown = await response.json()
    if (typeof data !== 'object' || data === null) {
      throw new Error('Invalid proof service response')
    }
    if (broadcast) {
      if (!('tx_hash' in data) || !isHexWithLength(data.tx_hash, 64)) {
        throw new Error('Invalid proof service response: invalid tx_hash')
      }
      return { tx_hash: data.tx_hash }
    }
    if (
      !('proof' in data) ||
      typeof data.proof !== 'string' ||
      !('pub_key_hash_sha256' in data) ||
      typeof data.pub_key_hash_sha256 !== 'string' ||
      !('message_text' in data) ||
      typeof data.message_text !== 'string' ||
      !('bitcoin_address' in data) ||
      typeof data.bitcoin_address !== 'string' ||
      !('claimer_address' in data) ||
      typeof data.claimer_address !== 'string'
    ) {
      throw new Error('Invalid proof service response')
    }
    if (
      data.message_text !==
        getClaimMessageText({
          chainId,
          bitcoinAddress,
          qbtcAddress: claimerAddress,
        }) ||
      data.bitcoin_address !== bitcoinAddress ||
      data.claimer_address !== claimerAddress ||
      ('receiver_address' in data && data.receiver_address !== '') ||
      ('referrer_address' in data && data.referrer_address !== '')
    ) {
      throw new Error('Proof service response does not match the signed claim')
    }
    const proof = {
      proof: data.proof,
      pub_key_hash_sha256: data.pub_key_hash_sha256,
      message_text: data.message_text,
      bitcoin_address: data.bitcoin_address,
      claimer_address: data.claimer_address,
      utxos: utxos.map(({ txid, vout }) => ({ txid, vout })),
    }
    assertValidClaimProofResponse(proof)
    return proof
  } finally {
    clearTimeout(timeout)
  }
}
