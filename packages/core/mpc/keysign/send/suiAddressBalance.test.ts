import { create } from '@bufbuild/protobuf'
import { Transaction } from '@mysten/sui/transactions'
import { fromBase64 } from '@mysten/sui/utils'
import { Chain } from '@vultisig/core-chain/Chain'
import type { SuiCoinObject } from '@vultisig/core-chain/chains/sui/listAllCoins'
import { CoinSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/coin_pb'
import { KeysignPayloadSchema } from '@vultisig/core-mpc/types/vultisig/keysign/v1/keysign_message_pb'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const golden = {
  sender: '0x000000000000000000000000000000000000000000000000000000000000000a',
  recipient: '0x0000000000000000000000000000000000000000000000000000000000000001',
  chainIdentifier: '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S',
  minEpoch: 1332,
  gasPrice: '100',
  gasBudget: '3000000',
  nonce: 12345678,
  suiAddressBalanceSend: {
    coinType: '0x2::sui::SUI',
    amount: '1000000000',
    bcsBase64:
      'AAACAgAAypo7AAAAAAAHAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIDc3VpA1NVSQAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIEY29pbgxyZWRlZW1fZnVuZHMBBwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACA3N1aQNTVUkAAQEAAAEBAgAAAQEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApkAAAAAAAAAMDGLQAAAAAAAgE0BQAAAAAAAAE1BQAAAAAAAAAAIDWDSorBfKSPsUrI+ZwXyYdH6V3QcpSuQaRrOCJGpEmbTmG8AA==',
  },
  usdcAddressBalanceSend: {
    coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
    amount: '1000000',
    bcsBase64:
      'AAACAgBAQg8AAAAAAAAH26NGcuMMsGWx+T46tVMYdo/W/vZsFZQsn3y4RuL5AOcEdXNkYwRVU0RDAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgRjb2luDHJlZGVlbV9mdW5kcwEH26NGcuMMsGWx+T46tVMYdo/W/vZsFZQsn3y4RuL5AOcEdXNkYwRVU0RDAAEBAAABAQIAAAEBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKZAAAAAAAAADAxi0AAAAAAAIBNAUAAAAAAAABNQUAAAAAAAAAACA1g0qKwXykj7FKyPmcF8mHR+ld0HKUrkGkazgiRqRJm05hvAA=',
  },
}

const { client } = vi.hoisted(() => ({
  client: {
    getBalance: vi.fn(),
    listCoins: vi.fn(),
    simulateTransaction: vi.fn(),
    core: {
      getCurrentSystemState: vi.fn(),
      getChainIdentifier: vi.fn(),
    },
  },
}))

vi.mock('@vultisig/core-chain/chains/sui/client', () => ({
  getSuiClient: () => client,
}))

// The golden vectors were simulated with nonce 12345678 (big-endian 00 bc 61 4e).
vi.mock('@noble/hashes/utils.js', async importOriginal => ({
  ...(await importOriginal<typeof import('@noble/hashes/utils.js')>()),
  randomBytes: () => new Uint8Array([0x00, 0xbc, 0x61, 0x4e]),
}))

import { BuildKeysignPayloadError } from '../error'
import { getSuiAddressBalanceSendSignData, planSuiAddressBalanceSend } from './suiAddressBalance'

const suiType = '0x2::sui::SUI'
const usdcType = golden.usdcAddressBalanceSend.coinType
const gasBudget = BigInt(golden.gasBudget)

const coinObject = (id: number, balance: bigint, coinType = suiType): SuiCoinObject => ({
  coinType,
  coinObjectId: `0x${id.toString(16).padStart(64, '0')}`,
  version: `${id}`,
  digest: '5PLj4rE6ZP1AXwT9CkyzX1zNvfSFVAKUB7T5uf5RCXvY',
  balance: balance.toString(),
})

const notEnoughFunds = expect.objectContaining({
  name: 'BuildKeysignPayloadError',
  type: 'not-enough-funds',
})

describe('planSuiAddressBalanceSend', () => {
  it('sends SUI purely from the address balance, gas included', () => {
    expect(
      planSuiAddressBalanceSend({
        amount: 1_000n,
        gasBudget,
        suiCoins: [],
        suiAddressBalance: 1_000n + gasBudget,
      })
    ).toEqual({
      coinInputs: [],
      withdrawAmount: 1_000n,
      gasCoinAmount: 0n,
      gasPayment: [],
    })
  })

  it('sends a token purely from its address balance with gas from the SUI address balance', () => {
    expect(
      planSuiAddressBalanceSend({
        amount: 1_000n,
        gasBudget,
        suiCoins: [],
        suiAddressBalance: gasBudget,
        token: { coins: [], addressBalance: 1_000n },
      })
    ).toEqual({
      coinInputs: [],
      withdrawAmount: 1_000n,
      gasCoinAmount: 0n,
      gasPayment: [],
    })
  })

  it('spends owned SUI coins first and withdraws only the shortfall', () => {
    const coin = coinObject(1, 400n)
    expect(
      planSuiAddressBalanceSend({
        amount: 1_000n,
        gasBudget,
        suiCoins: [coin],
        suiAddressBalance: 600n + gasBudget,
      })
    ).toEqual({
      coinInputs: [coin],
      withdrawAmount: 600n,
      gasCoinAmount: 0n,
      gasPayment: [],
    })
  })

  it('pays a coin-backed token send gas from the SUI address balance when no SUI coin covers it', () => {
    const token = coinObject(1, 5_000n, usdcType)
    expect(
      planSuiAddressBalanceSend({
        amount: 1_000n,
        gasBudget,
        suiCoins: [coinObject(2, gasBudget - 1n)],
        suiAddressBalance: gasBudget,
        token: { coins: [token], addressBalance: 0n },
      })
    ).toEqual({
      coinInputs: [token],
      withdrawAmount: 0n,
      gasCoinAmount: 0n,
      gasPayment: [],
    })
  })

  it('prefers the smallest covering SUI coin for gas over the SUI address balance', () => {
    const smallest = coinObject(3, gasBudget)
    expect(
      planSuiAddressBalanceSend({
        amount: 1_000n,
        gasBudget,
        suiCoins: [coinObject(2, gasBudget * 2n), smallest],
        suiAddressBalance: gasBudget,
        token: { coins: [], addressBalance: 1_000n },
      }).gasPayment
    ).toEqual([smallest])
  })

  it('pays gas whole from SUI coins when the address balance cannot, topping up the send from the gas coin', () => {
    const coin = coinObject(1, 5_000n)
    expect(
      planSuiAddressBalanceSend({
        amount: 4_000n,
        gasBudget: 3_000n,
        suiCoins: [coin],
        suiAddressBalance: 2_000n,
      })
    ).toEqual({
      coinInputs: [],
      withdrawAmount: 2_000n,
      gasCoinAmount: 2_000n,
      gasPayment: [coin],
    })
  })

  it.each([
    [
      'SUI coins plus address balance below amount plus gas',
      { suiCoins: [coinObject(1, 400n)], suiAddressBalance: 599n + gasBudget },
    ],
    [
      'gas split across a coin and the address balance',
      {
        suiCoins: [coinObject(1, 1_500n)],
        suiAddressBalance: 2_500n,
        gasBudget: 3_000n,
      },
    ],
    [
      'a token address balance short of the amount',
      {
        suiCoins: [],
        suiAddressBalance: gasBudget,
        token: { coins: [], addressBalance: 999n },
      },
    ],
    [
      'a token send with no SUI for gas',
      {
        suiCoins: [],
        suiAddressBalance: gasBudget - 1n,
        token: { coins: [], addressBalance: 1_000n },
      },
    ],
  ])('refuses %s', (_, funding) => {
    expect(() => planSuiAddressBalanceSend({ amount: 1_000n, gasBudget, ...funding })).toThrow(notEnoughFunds)
  })
})

type Holdings = Record<string, { coins: SuiCoinObject[]; addressBalance: bigint }>

const holdWallet = (holdings: Holdings) => {
  client.getBalance.mockImplementation(async ({ coinType }: { coinType: string }) => {
    const { coins = [], addressBalance = 0n } = holdings[coinType] ?? {}
    const coinBalance = coins.reduce((total, coin) => total + BigInt(coin.balance), 0n)
    return {
      balance: {
        coinType,
        balance: (coinBalance + addressBalance).toString(),
        coinBalance: coinBalance.toString(),
        addressBalance: addressBalance.toString(),
      },
    }
  })
  client.listCoins.mockImplementation(async ({ coinType }: { coinType: string }) => ({
    objects: (holdings[coinType]?.coins ?? []).map(coin => ({
      objectId: coin.coinObjectId,
      version: coin.version,
      digest: coin.digest,
      type: `0x2::coin::Coin<${coinType}>`,
      balance: coin.balance,
    })),
    hasNextPage: false,
    cursor: null,
  }))
}

/** Gas used that prices, with the 15% headroom, to exactly the golden budget. */
const goldenSimulation = {
  $kind: 'Transaction',
  Transaction: {
    status: { success: true, error: null },
    effects: {
      gasUsed: {
        computationCost: '2608696',
        storageCost: '0',
        storageRebate: '0',
      },
    },
  },
}

const sendPayload = ({ coinType, amount, memo }: { coinType?: string; amount: string; memo?: string }) =>
  create(KeysignPayloadSchema, {
    coin: create(CoinSchema, {
      chain: Chain.Sui,
      ticker: coinType ? 'USDC' : 'SUI',
      address: golden.sender,
      contractAddress: coinType ?? '',
      isNativeToken: !coinType,
      decimals: coinType ? 6 : 9,
    }),
    toAddress: golden.recipient,
    toAmount: amount,
    memo,
  })

const unsignedTxMsg = (result: Awaited<ReturnType<typeof getSuiAddressBalanceSendSignData>>) => {
  if (result?.signData?.case !== 'signSui') throw new Error(`expected signSui, got ${result?.signData?.case}`)
  return result.signData.value.unsignedTxMsg
}

describe('getSuiAddressBalanceSendSignData', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    client.core.getCurrentSystemState.mockResolvedValue({
      systemState: {
        epoch: String(golden.minEpoch),
        referenceGasPrice: golden.gasPrice,
      },
    })
    client.core.getChainIdentifier.mockResolvedValue({
      chainIdentifier: golden.chainIdentifier,
    })
    client.simulateTransaction.mockResolvedValue(goldenSimulation)
  })

  it('leaves a wallet with no address balance on the WalletCore path without listing coins', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 0n } })

    await expect(getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000' }))).resolves.toBeUndefined()
    expect(client.listCoins).not.toHaveBeenCalled()
  })

  it('leaves a send its owned coins already cover on the WalletCore path', async () => {
    holdWallet({
      [suiType]: {
        coins: [coinObject(1, 1_000n + gasBudget)],
        addressBalance: 5n,
      },
    })

    await expect(getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000' }))).resolves.toBeUndefined()
    expect(client.simulateTransaction).not.toHaveBeenCalled()
  })

  it.each([
    ['SUI', undefined, golden.suiAddressBalanceSend],
    ['USDC', usdcType, golden.usdcAddressBalanceSend],
  ])('builds the golden %s address-balance transfer bytes', async (_, coinType, vector) => {
    holdWallet({
      [suiType]: {
        coins: [],
        addressBalance: 10n * gasBudget + BigInt(coinType ? 0 : vector.amount),
      },
      ...(coinType ? { [coinType]: { coins: [], addressBalance: BigInt(vector.amount) } } : {}),
    })

    const signData = await getSuiAddressBalanceSendSignData(sendPayload({ coinType, amount: vector.amount }))

    expect(unsignedTxMsg(signData)).toBe(vector.bcsBase64)
  })

  it('prices the transaction at the simulated budget', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 10n * gasBudget } })
    client.simulateTransaction.mockResolvedValue({
      ...goldenSimulation,
      Transaction: {
        ...goldenSimulation.Transaction,
        effects: {
          gasUsed: {
            computationCost: '1000000',
            storageCost: '1000000',
            storageRebate: '0',
          },
        },
      },
    })

    const signData = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000' }))

    expect(Transaction.from(fromBase64(unsignedTxMsg(signData))).getData().gasData.budget).toBe('2300000')
  })

  it('smashes multiple SUI gas coins for a token send when no single coin covers gas', () => {
    const c1 = coinObject(1, 1_800_000n)
    const c2 = coinObject(2, 1_500_000n)
    expect(
      planSuiAddressBalanceSend({
        amount: 1_000n,
        gasBudget: 3_000_000n,
        suiCoins: [c1, c2],
        suiAddressBalance: 0n,
        token: { coins: [], addressBalance: 1_000n },
      }).gasPayment
    ).toEqual([c1, c2])
  })

  it('falls back to the default budget plus headroom on a transport error', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 10n * gasBudget } })
    const wrappedFetch = Object.assign(new Error('fetch failed'), {
      code: 'INTERNAL',
    })
    client.simulateTransaction.mockRejectedValue(wrappedFetch)

    const signData = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000' }))

    expect(Transaction.from(fromBase64(unsignedTxMsg(signData))).getData().gasData.budget).toBe('3450000')
  })

  it('propagates non-transport RPC rejections instead of falling back to a signable payload', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 10n * gasBudget } })
    const serverInternal = Object.assign(new Error('MoveAbort in 0x2::coin'), {
      code: 'INTERNAL',
    })
    client.simulateTransaction.mockRejectedValue(serverInternal)

    await expect(getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000' }))).rejects.toThrow('MoveAbort')
  })

  it('supports sendMaxAmount on an address-balance-only native SUI wallet', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 10_000_000n } })
    client.simulateTransaction.mockResolvedValue({
      ...goldenSimulation,
      Transaction: {
        ...goldenSimulation.Transaction,
        effects: {
          gasUsed: {
            computationCost: '1000000',
            storageCost: '1000000',
            storageRebate: '0',
          },
        },
      },
    })

    const result = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '10000000' }), { sendMaxAmount: true })

    expect(result?.amount).toBe(7_700_000n)
    expect(Transaction.from(fromBase64(unsignedTxMsg(result))).getData().gasData.budget).toBe('2300000')
  })

  it('simulates and sends when available fee headroom is below the default 3M draft budget', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 3_500_000n } })
    client.simulateTransaction.mockResolvedValue({
      ...goldenSimulation,
      Transaction: {
        ...goldenSimulation.Transaction,
        effects: {
          gasUsed: {
            computationCost: '1000000',
            storageCost: '500000',
            storageRebate: '0',
          },
        },
      },
    })

    const result = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000000' }))

    expect(Transaction.from(fromBase64(unsignedTxMsg(result))).getData().gasData.budget).toBe('1725000')
  })

  it('ignores zero-balance coin objects when building a SIP-58 send', async () => {
    holdWallet({
      [suiType]: { coins: [coinObject(1, 0n)], addressBalance: 10_000_000n },
    })

    const result = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000000' }))
    expect(Transaction.from(fromBase64(unsignedTxMsg(result))).getData().gasData.budget).toBe('3000000')
  })

  it('caps native draft budget to the largest single gas source (2M coin + 1.5M addressBalance)', async () => {
    holdWallet({
      [suiType]: {
        coins: [coinObject(1, 2_000_000n)],
        addressBalance: 1_500_000n,
      },
    })
    client.simulateTransaction.mockResolvedValue({
      ...goldenSimulation,
      Transaction: {
        ...goldenSimulation.Transaction,
        effects: {
          gasUsed: {
            computationCost: '1000000',
            storageCost: '500000',
            storageRebate: '0',
          },
        },
      },
    })

    const fixed = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '500000' }))
    expect(Transaction.from(fromBase64(unsignedTxMsg(fixed))).getData().gasData.budget).toBe('1725000')

    const max = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '3500000' }), { sendMaxAmount: true })
    expect(max?.amount).toBe(1_775_000n)
  })

  it('handles mixed native sendMaxAmount fee quotes where coins cover amount but not amount + gas', async () => {
    holdWallet({
      [suiType]: {
        coins: [coinObject(1, 5_000_000n)],
        addressBalance: 4_000_000n,
      },
    })

    const result = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '5000000' }), { sendMaxAmount: true })
    expect(result?.signData?.case).toBe('signSui')
  })

  it('propagates structured INVALID_ARGUMENT or GraphQL errors even if message says timed out', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 10n * gasBudget } })
    const rpcErr = Object.assign(new Error('execution timed out'), {
      code: 'INVALID_ARGUMENT',
    })
    client.simulateTransaction.mockRejectedValueOnce(rpcErr)
    await expect(getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000' }))).rejects.toThrow('timed out')

    const gqlErr = Object.assign(new Error('query timed out'), {
      name: 'SuiGraphQLClientError',
      errors: [{ message: 'query timed out' }],
    })
    client.simulateTransaction.mockRejectedValueOnce(gqlErr)
    await expect(getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000' }))).rejects.toThrow('timed out')
  })

  it('re-simulates until funding shape converges (and stops if a 3rd shape diverges)', async () => {
    const coin1 = coinObject(1, 1_500_000n)
    const coin2 = coinObject(2, 2_000_000n)
    holdWallet({
      [suiType]: { coins: [coin1, coin2], addressBalance: 3_100_000n },
    })
    client.simulateTransaction
      .mockResolvedValueOnce({
        ...goldenSimulation,
        Transaction: {
          ...goldenSimulation.Transaction,
          effects: {
            gasUsed: {
              computationCost: '2800000',
              storageCost: '0',
              storageRebate: '0',
            },
          },
        },
      })
      .mockResolvedValueOnce({
        ...goldenSimulation,
        Transaction: {
          ...goldenSimulation.Transaction,
          effects: {
            gasUsed: {
              computationCost: '2900000',
              storageCost: '0',
              storageRebate: '0',
            },
          },
        },
      })

    const result = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000000' }))

    expect(client.simulateTransaction).toHaveBeenCalledTimes(2)
    expect(Transaction.from(fromBase64(unsignedTxMsg(result))).getData().gasData.budget).toBe('3335000')
  })

  it('raises an out-of-gas draft budget and signs only after the raised budget simulates cleanly', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 10n * gasBudget } })
    client.simulateTransaction
      .mockResolvedValueOnce({
        $kind: 'FailedTransaction',
        FailedTransaction: {
          status: { success: false, error: { message: 'InsufficientGas' } },
          effects: {
            gasUsed: {
              computationCost: '3000000',
              storageCost: '0',
              storageRebate: '0',
            },
          },
        },
      })
      .mockResolvedValueOnce({
        ...goldenSimulation,
        Transaction: {
          ...goldenSimulation.Transaction,
          effects: {
            gasUsed: {
              computationCost: '3200000',
              storageCost: '0',
              storageRebate: '0',
            },
          },
        },
      })

    const result = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000' }))

    expect(client.simulateTransaction).toHaveBeenCalledTimes(2)
    const secondSimulated = client.simulateTransaction.mock.calls[1][0].transaction as Uint8Array
    expect(Transaction.from(secondSimulated).getData().gasData.budget).toBe('3450000')
    expect(Transaction.from(fromBase64(unsignedTxMsg(result))).getData().gasData.budget).toBe('3680000')
  })

  it('keeps a budget raised after an out-of-gas run when the re-simulation hits a transport error', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 10n * gasBudget } })
    client.simulateTransaction
      .mockResolvedValueOnce({
        $kind: 'FailedTransaction',
        FailedTransaction: {
          status: { success: false, error: { message: 'InsufficientGas' } },
          effects: {
            gasUsed: {
              computationCost: '4000000',
              storageCost: '0',
              storageRebate: '0',
            },
          },
        },
      })
      .mockRejectedValueOnce(Object.assign(new Error('fetch failed'), { code: 'INTERNAL' }))

    const result = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000' }))

    expect(client.simulateTransaction).toHaveBeenCalledTimes(2)
    // The padded default (3,450,000) is below what the out-of-gas run proved
    // necessary, so the fallback must not lower the budget back to it.
    expect(Transaction.from(fromBase64(unsignedTxMsg(result))).getData().gasData.budget).toBe('4600000')
  })

  it('keeps the simulated draft budget when only the 15% safety margin exceeds headroom', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 3_500_000n } })
    client.simulateTransaction.mockResolvedValueOnce({
      ...goldenSimulation,
      Transaction: {
        ...goldenSimulation.Transaction,
        effects: {
          gasUsed: {
            computationCost: '2300000',
            storageCost: '0',
            storageRebate: '0',
          },
        },
      },
    })

    const result = await getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000000' }))

    expect(client.simulateTransaction).toHaveBeenCalledTimes(1)
    expect(Transaction.from(fromBase64(unsignedTxMsg(result))).getData().gasData.budget).toBe('2500000')
  })

  it('rejects instead of signing the unsimulated draft when the transport fallback exceeds headroom', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 3_500_000n } })
    client.simulateTransaction.mockRejectedValue(Object.assign(new Error('fetch failed'), { code: 'INTERNAL' }))

    await expect(getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000000' }))).rejects.toThrow(notEnoughFunds)
    expect(client.simulateTransaction).toHaveBeenCalledTimes(1)
  })

  it('rejects a transfer the chain refuses in simulation', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 10n * gasBudget } })
    client.simulateTransaction.mockResolvedValue({
      $kind: 'FailedTransaction',
      FailedTransaction: {
        status: {
          success: false,
          error: { message: 'InsufficientFundsForWithdraw' },
        },
        effects: { gasUsed: { computationCost: '1000', storageCost: '0' } },
      },
    })

    await expect(getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000' }))).rejects.toThrow(
      'InsufficientFundsForWithdraw'
    )
  })

  it('rejects a truly underfunded send below minimum gas before simulating', async () => {
    holdWallet({
      [suiType]: {
        coins: [coinObject(1, 400n)],
        addressBalance: 599n + 2_000n,
      },
    })

    await expect(getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000' }))).rejects.toBeInstanceOf(
      BuildKeysignPayloadError
    )
    expect(client.simulateTransaction).not.toHaveBeenCalled()
  })

  it('rejects a memo instead of dropping it from the transfer', async () => {
    holdWallet({ [suiType]: { coins: [], addressBalance: 10n * gasBudget } })

    await expect(getSuiAddressBalanceSendSignData(sendPayload({ amount: '1000', memo: 'hi' }))).rejects.toThrow(
      'Sui transactions do not support a memo'
    )
  })
})
