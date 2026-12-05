import { Transaction } from '@mysten/sui/transactions'
import { fromBase64, toBase64 } from '@mysten/sui/utils'
import { describe, expect, it } from 'vitest'

import { getSuiPrebuiltGasData } from './prebuiltGasData'

const golden = {
  sender: '0x000000000000000000000000000000000000000000000000000000000000000a',
  recipient: '0x0000000000000000000000000000000000000000000000000000000000000001',
  gasPrice: '100',
  gasBudget: '3000000',
  suiAddressBalanceSend: {
    bcsBase64:
      'AAACAgAAypo7AAAAAAAHAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIDc3VpA1NVSQAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIEY29pbgxyZWRlZW1fZnVuZHMBBwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACA3N1aQNTVUkAAQEAAAEBAgAAAQEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApkAAAAAAAAAMDGLQAAAAAAAgE0BQAAAAAAAAE1BQAAAAAAAAAAIDWDSorBfKSPsUrI+ZwXyYdH6V3QcpSuQaRrOCJGpEmbTmG8AA==',
  },
  usdcAddressBalanceSend: {
    bcsBase64:
      'AAACAgBAQg8AAAAAAAAH26NGcuMMsGWx+T46tVMYdo/W/vZsFZQsn3y4RuL5AOcEdXNkYwRVU0RDAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgRjb2luDHJlZGVlbV9mdW5kcwEH26NGcuMMsGWx+T46tVMYdo/W/vZsFZQsn3y4RuL5AOcEdXNkYwRVU0RDAAEBAAABAQIAAAEBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKZAAAAAAAAADAxi0AAAAAAAIBNAUAAAAAAAABNQUAAAAAAAAAACA1g0qKwXykj7FKyPmcF8mHR+ld0HKUrkGkazgiRqRJm05hvAA=',
  },
}

const validDuringLength = 1 + (1 + 8) * 2 + 1 + 1 + 1 + 32 + 4

/** The golden SUI transfer with its `ValidDuring` expiration swapped for `bytes`. */
const withExpiration = (bytes: number[]): string => {
  const data = fromBase64(golden.suiAddressBalanceSend.bcsBase64)
  return toBase64(new Uint8Array([...data.subarray(0, data.length - validDuringLength), ...bytes]))
}

describe('getSuiPrebuiltGasData', () => {
  it('reads gas from a SIP-58 FundsWithdrawal + ValidDuring transfer', () => {
    expect(getSuiPrebuiltGasData(golden.usdcAddressBalanceSend.bcsBase64)).toEqual({
      gasBudget: golden.gasBudget,
      referenceGasPrice: golden.gasPrice,
    })
  })

  it('reads gas from a valid TransactionExpiration::Validity without allowed proposers', () => {
    const raw = fromBase64(golden.suiAddressBalanceSend.bcsBase64)
    const window = Array.from(raw.subarray(raw.length - validDuringLength + 1))
    const validity = withExpiration([3, ...window, 0])
    expect(() => Transaction.from(fromBase64(validity))).toThrow('Unknown value 3 for enum TransactionExpiration')

    expect(getSuiPrebuiltGasData(validity)).toEqual({
      gasBudget: golden.gasBudget,
      referenceGasPrice: golden.gasPrice,
    })
  })

  it('rejects a transaction truncated after GasData or with malformed Validity tail', () => {
    expect(getSuiPrebuiltGasData(withExpiration([]))).toBeUndefined()
    expect(getSuiPrebuiltGasData(withExpiration([3, 0xde, 0xad, 0xbe, 0xef]))).toBeUndefined()
  })

  it('rejects Validity with empty or unsorted allowed proposers', () => {
    const raw = fromBase64(golden.suiAddressBalanceSend.bcsBase64)
    const window = Array.from(raw.subarray(raw.length - validDuringLength + 1))
    const emptyProposers = withExpiration([3, ...window, 1, 0x34, 0x05, 0, 0, 0, 0, 0, 0, 0])
    const unsortedProposers = withExpiration([3, ...window, 1, 0x34, 0x05, 0, 0, 0, 0, 0, 0, 2, 3, 0, 0, 0, 1, 0, 0, 0])
    expect(getSuiPrebuiltGasData(emptyProposers)).toBeUndefined()
    expect(getSuiPrebuiltGasData(unsortedProposers)).toBeUndefined()
  })

  it('still reads gas from a coin-object transfer with no expiration', async () => {
    const tx = new Transaction()
    tx.setSender(golden.sender)
    tx.transferObjects([tx.splitCoins(tx.gas, [1_000n])[0]], golden.recipient)
    tx.setGasPayment([
      {
        objectId: `0x${'7'.repeat(64)}`,
        version: '3',
        digest: '5PLj4rE6ZP1AXwT9CkyzX1zNvfSFVAKUB7T5uf5RCXvY',
      },
    ])
    tx.setGasPrice(750n)
    tx.setGasBudget(2_500_000n)

    expect(getSuiPrebuiltGasData(toBase64(await tx.build()))).toEqual({
      gasBudget: '2500000',
      referenceGasPrice: '750',
    })
  })

  it('returns undefined for bytes that are not a transaction', () => {
    expect(getSuiPrebuiltGasData(toBase64(new Uint8Array([1, 2, 3])))).toBeUndefined()
  })
})
