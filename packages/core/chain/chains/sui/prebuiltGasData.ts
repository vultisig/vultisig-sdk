import { bcs } from '@mysten/sui/bcs'
import { fromBase64 } from '@mysten/sui/utils'
import { attempt } from '@vultisig/lib-utils/attempt'

export type SuiPrebuiltGasData = {
  gasBudget: string
  referenceGasPrice: string
}

const canonicalBase64Pattern = /^[A-Za-z0-9+/]*={0,2}$/

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, index) => byte === b[index])

const validityWindow = {
  minEpoch: bcs.option(bcs.u64()),
  maxEpoch: bcs.option(bcs.u64()),
  minTimestamp: bcs.option(bcs.u64()),
  maxTimestamp: bcs.option(bcs.u64()),
  chain: bcs.ObjectDigest,
  nonce: bcs.u32(),
}

// Mirrors sui-types mainnet-v1.85.2 so `TransactionExpiration::Validity` (tag 3)
// decodes and round-trips completely on pinned `@mysten/sui` 2.22.1.
const suiTransactionExpiration = bcs.enum('TransactionExpiration', {
  None: null,
  Epoch: bcs.u64(),
  ValidDuring: bcs.struct('ValidDuring', validityWindow),
  Validity: bcs.struct('Validity', {
    ...validityWindow,
    allowedProposers: bcs.option(
      bcs.struct('AllowedProposers', {
        epoch: bcs.u64(),
        proposers: bcs.vector(bcs.u32()),
      })
    ),
  }),
})

const suiTransactionData = bcs.enum('TransactionData', {
  V1: bcs.struct('TransactionDataV1', {
    kind: bcs.TransactionKind,
    sender: bcs.Address,
    gasData: bcs.GasData,
    expiration: suiTransactionExpiration,
  }),
})

type ParsedTransactionData = ReturnType<typeof suiTransactionData.parse>

const hasValidAllowedProposers = (expiration: ParsedTransactionData['V1']['expiration']): boolean => {
  if (expiration.$kind !== 'Validity') return true
  const allowed = expiration.Validity.allowedProposers
  if (!allowed) return true
  const { proposers } = allowed
  if (proposers.length === 0) return false
  for (let i = 1; i < proposers.length; i += 1) {
    if (proposers[i] <= proposers[i - 1]) return false
  }
  return true
}

/**
 * Read the gas budget and price already baked into a pre-built Sui transaction
 * (a dApp-supplied or SwapKit-supplied PTB, base64 BCS `TransactionData`).
 *
 * Signing never consults these — the bytes are hashed and signed verbatim — but
 * the keysign payload carries them so the fee shown to the user matches what
 * the chain will actually charge. Decoding failures return `undefined` rather
 * than throwing: a display concern must never block an otherwise signable
 * transaction.
 */
export const getSuiPrebuiltGasData = (unsignedTxMsg: string): SuiPrebuiltGasData | undefined => {
  if (unsignedTxMsg.length === 0 || unsignedTxMsg.length % 4 !== 0 || !canonicalBase64Pattern.test(unsignedTxMsg)) {
    return undefined
  }
  const result = attempt(() => {
    const rawBytes = fromBase64(unsignedTxMsg)
    if (Buffer.from(rawBytes).toString('base64') !== unsignedTxMsg) {
      return undefined
    }
    const decoded = suiTransactionData.parse(rawBytes)
    if (!bytesEqual(rawBytes, suiTransactionData.serialize(decoded).toBytes())) {
      return undefined
    }
    if (!hasValidAllowedProposers(decoded.V1.expiration)) {
      return undefined
    }
    return decoded.V1.gasData
  })

  if ('error' in result || !result.data) {
    return undefined
  }

  const { budget, price } = result.data

  if (!budget) {
    return undefined
  }

  return {
    gasBudget: String(budget),
    referenceGasPrice: price ? String(price) : '',
  }
}
