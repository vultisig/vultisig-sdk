import { PublicKey, SystemProgram, VersionedMessage } from '@solana/web3.js'

import { solanaConfig } from './solanaConfig'

const computeBudgetProgramId = new PublicKey('ComputeBudget111111111111111111111111111111')
const ed25519ProgramId = new PublicKey('Ed25519SigVerify111111111111111111111111111')
const secp256k1ProgramId = new PublicKey('KeccakSecp256k11111111111111111111111111111')
const secp256r1ProgramId = new PublicKey('Secp256r1SigVerify1111111111111111111111111')
const signatureVerificationProgramIds = [ed25519ProgramId, secp256k1ProgramId, secp256r1ProgramId]

/**
 * Programs with a fixed 3,000-unit default in Agave's builtin-cost table.
 * Vote remains at 200,000 on current mainnet after SIMD-0387; migrated Core
 * BPF programs and secp256r1 also use the ordinary 200,000-unit default.
 */
const builtinProgramIds = [
  SystemProgram.programId,
  computeBudgetProgramId,
  ed25519ProgramId,
  secp256k1ProgramId,
  new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'),
  new PublicKey('BPFLoader1111111111111111111111111111111111'),
  new PublicKey('BPFLoader2111111111111111111111111111111111'),
  new PublicKey('LoaderV411111111111111111111111111111111111'),
]

/** ComputeBudget `SetComputeUnitLimit` / `SetComputeUnitPrice` one-byte tags. */
export const computeBudgetDiscriminators = { setUnitLimit: 2, setUnitPrice: 3 } as const

const littleEndianBigInt = (bytes: Uint8Array): bigint =>
  bytes.reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n)

/** `SetComputeUnitLimit`'s `u32` argument. */
export const computeUnitLimitArgument = (data: Uint8Array): number | undefined => {
  if (data.length !== 5 || data[0] !== computeBudgetDiscriminators.setUnitLimit) return undefined
  return Number(littleEndianBigInt(data.slice(1, 5)))
}

/**
 * `SetComputeUnitPrice`'s `u64` argument, in micro-lamports per compute unit.
 * The fee it produces is `price × limit`, so this is a spend.
 */
export const computeUnitPriceArgument = (data: Uint8Array): bigint | undefined => {
  if (data.length !== 9 || data[0] !== computeBudgetDiscriminators.setUnitPrice) return undefined
  return littleEndianBigInt(data.slice(1, 9))
}

const maxComputeUnitLimit = 1_400_000n
const defaultInstructionComputeUnitLimit = 200_000n
const builtinInstructionComputeUnitLimit = 3_000n
const microLamportsPerLamport = 1_000_000n

/**
 * What the runtime charges for a transaction message: the base fee for each
 * required transaction and precompile signature plus the prioritization fee its ComputeBudget
 * instructions set, rounded up to a whole lamport as the runtime rounds it.
 *
 * A price without a limit is charged against the default limit: 3,000 units
 * for each program in the small builtin-cost table (ComputeBudget counts
 * too) and 200,000 for any other, up to the 1.4M cap. Program ids are never
 * loaded from address lookup tables, so the message alone is enough.
 */
export const getSolanaMessageFee = (message: VersionedMessage): bigint => {
  let unitLimit: bigint | undefined
  let unitPrice = 0n
  let defaultUnitLimit = 0n
  let signatureCount = BigInt(message.header.numRequiredSignatures)

  for (const { programIdIndex, data } of message.compiledInstructions) {
    const programId = message.staticAccountKeys[programIdIndex]
    if (signatureVerificationProgramIds.some(id => id.equals(programId))) {
      // The runtime charges the declared first-byte count before execution,
      // including when verification later fails. Empty data declares none.
      signatureCount += BigInt(data[0] ?? 0)
    }
    defaultUnitLimit += builtinProgramIds.some(id => id.equals(programId))
      ? builtinInstructionComputeUnitLimit
      : defaultInstructionComputeUnitLimit

    if (!programId.equals(computeBudgetProgramId)) continue

    const limit = computeUnitLimitArgument(data)
    if (limit !== undefined) unitLimit = BigInt(limit)

    const price = computeUnitPriceArgument(data)
    if (price !== undefined) unitPrice = price
  }

  const requestedLimit = unitLimit ?? defaultUnitLimit
  const chargedLimit = requestedLimit < maxComputeUnitLimit ? requestedLimit : maxComputeUnitLimit
  const priorityFee = (unitPrice * chargedLimit + microLamportsPerLamport - 1n) / microLamportsPerLamport

  return BigInt(solanaConfig.baseFee) * signatureCount + priorityFee
}
