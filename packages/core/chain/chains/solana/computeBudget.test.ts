import {
  ComputeBudgetProgram,
  Ed25519Program,
  Keypair,
  PublicKey,
  Secp256k1Program,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { describe, expect, it } from 'vitest'

import jupiterSwapFixtures from '../../fixtures/jupiter-swap-transactions.json'
import lifiSwapFixtures from '../../fixtures/lifi-solana-swap-transactions.json'
import { getSolanaMessageFee } from './computeBudget'

const payer = Keypair.generate().publicKey
const cosigner = Keypair.generate().publicKey
const recentBlockhash = '44jzmJEahEFTHexSNLkLfXXXyKggtpT2jJuJ3hdCBbsB'
const memoProgramId = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')

const transfer = (from: PublicKey = payer) =>
  SystemProgram.transfer({ fromPubkey: from, toPubkey: cosigner, lamports: 1 })

const v0Message = (instructions: TransactionInstruction[]) =>
  new TransactionMessage({ payerKey: payer, recentBlockhash, instructions }).compileToV0Message()

const decode = (base64: string) => VersionedTransaction.deserialize(Buffer.from(base64, 'base64')).message

describe('getSolanaMessageFee', () => {
  const secp256r1ProgramId = new PublicKey('Secp256r1SigVerify1111111111111111111111111')
  const verification = (programId: PublicKey, signatures = 1) =>
    new TransactionInstruction({ programId, keys: [], data: Buffer.from([signatures]) })

  // Signature counts are charged before execution, even if the precompile fails.
  it.each([Ed25519Program.programId, Secp256k1Program.programId, secp256r1ProgramId])(
    'charges precompile signatures for %s',
    programId => {
      expect(getSolanaMessageFee(v0Message([verification(programId, 3)]))).toBe(20_000n)
    }
  )

  it('adds all precompile signatures to multiple transaction signers', () => {
    expect(
      getSolanaMessageFee(
        v0Message([
          transfer(cosigner),
          verification(Ed25519Program.programId, 2),
          verification(Secp256k1Program.programId, 3),
          verification(secp256r1ProgramId, 1),
        ])
      )
    ).toBe(40_000n)
  })

  it('keeps explicit priority fees alongside precompile verification fees', () => {
    expect(
      getSolanaMessageFee(
        v0Message([
          ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_234_567 }),
          verification(Ed25519Program.programId),
        ])
      )
    ).toBe(380_371n)
  })

  it('does not infer signatures from unrelated program data or empty precompile data', () => {
    const empty = new TransactionInstruction({ programId: Ed25519Program.programId, keys: [], data: Buffer.alloc(0) })
    expect(getSolanaMessageFee(v0Message([empty, verification(memoProgramId, 255)]))).toBe(5_000n)
  })

  it('counts precompile signatures in legacy messages', () => {
    const message = new TransactionMessage({
      payerKey: payer,
      recentBlockhash,
      instructions: [verification(Ed25519Program.programId)],
    }).compileToLegacyMessage()
    expect(getSolanaMessageFee(message)).toBe(10_000n)
  })

  // Mainnet getFeeForMessage receipts, 2026-12-08 (Agave 4.5.0-rc.1).
  it.each([Ed25519Program.programId, Secp256k1Program.programId])(
    'uses the small default allocation for precompile %s',
    programId => {
      expect(
        getSolanaMessageFee(
          v0Message([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }), verification(programId)])
        )
      ).toBe(16_000n)
    }
  )

  it.each([
    'BPFLoaderUpgradeab1e11111111111111111111111',
    'BPFLoader1111111111111111111111111111111111',
    'BPFLoader2111111111111111111111111111111111',
    'LoaderV411111111111111111111111111111111111',
  ])('uses the small default allocation for loader %s', program => {
    expect(
      getSolanaMessageFee(
        v0Message([
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }),
          verification(new PublicKey(program), 0),
        ])
      )
    ).toBe(11_000n)
  })

  it('preserves the current mainnet Vote allocation rather than treating it as a small builtin', () => {
    expect(
      getSolanaMessageFee(
        v0Message([
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }),
          verification(new PublicKey('Vote111111111111111111111111111111111111111'), 0),
        ])
      )
    ).toBe(208_000n)
  })

  it('charges the base fee alone when no unit price is set', () => {
    expect(getSolanaMessageFee(v0Message([transfer()]))).toBe(5_000n)
  })

  it('charges the price against the set limit, rounded up to a whole lamport', () => {
    const message = v0Message([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_234_567 }),
      transfer(),
    ])

    // 300,000 × 1,234,567 / 1e6 = 370,370.1, rounded up to 370,371
    expect(getSolanaMessageFee(message)).toBe(375_371n)
  })

  // Without a limit, each expected value is what mainnet `getFeeForMessage`
  // returned for the same instructions on 2026-10-27.
  describe('a price without a limit', () => {
    const price = () => ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 })
    const memo = (text = 'memo') =>
      new TransactionInstruction({ programId: memoProgramId, keys: [], data: Buffer.from(text) })

    it('is charged 3,000 units per builtin instruction, ComputeBudget included', () => {
      expect(getSolanaMessageFee(v0Message([price(), transfer(), transfer()]))).toBe(14_000n)
    })

    it('is charged 200,000 units per instruction of any other program', () => {
      expect(getSolanaMessageFee(v0Message([price(), transfer(), memo()]))).toBe(211_000n)
    })

    it('is capped at 1.4M units', () => {
      const memos = Array.from({ length: 8 }, (_, i) => memo(`m${i}`))

      expect(getSolanaMessageFee(v0Message([price(), ...memos]))).toBe(1_405_000n)
    })
  })

  it('caps a set limit at 1.4M units', () => {
    const message = v0Message([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 2_000_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }),
      transfer(),
    ])

    expect(getSolanaMessageFee(message)).toBe(1_405_000n)
  })

  it('charges the base fee once per required signature', () => {
    expect(getSolanaMessageFee(v0Message([transfer(cosigner)]))).toBe(10_000n)
  })

  it('reads a legacy message the same way', () => {
    const message = new TransactionMessage({
      payerKey: payer,
      recentBlockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10 }), transfer()],
    }).compileToLegacyMessage()

    // 6,000 default units × 10 / 1e6 = 0.06, rounded up to 1 (mainnet agrees)
    expect(getSolanaMessageFee(message)).toBe(5_001n)
  })

  // Each expected value is what mainnet `getFeeForMessage` returned for the
  // fixture's message on 2026-10-26, with the blockhash refreshed (the fee
  // does not depend on it).
  it.each([
    ['Jupiter single-hop SOL -> USDC', jupiterSwapFixtures.singleHopSolToUsdc.swapTransaction, 105_000n],
    ['Jupiter multi-hop SOL -> BONK', jupiterSwapFixtures.multiHopSolToBonk.swapTransaction, 75_812n],
    ['LI.FI SOL -> USDC', lifiSwapFixtures.solToUsdc.swapTransaction, 48_423n],
  ])('matches the runtime fee for a recorded %s transaction', (_, swapTransaction, fee) => {
    expect(getSolanaMessageFee(decode(swapTransaction))).toBe(fee)
  })
})
