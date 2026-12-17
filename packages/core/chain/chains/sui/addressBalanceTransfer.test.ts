import { bcs } from '@mysten/sui/bcs'
import { Transaction } from '@mysten/sui/transactions'
import { fromBase64, toBase64 } from '@mysten/sui/utils'
import { describe, expect, it } from 'vitest'

import { buildSuiAddressBalanceTransfer } from './addressBalanceTransfer'
import type { SuiCoinObject } from './listAllCoins'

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

const suiType = '0x2::sui::SUI'

const network = {
  sender: golden.sender,
  recipient: golden.recipient,
  gasPrice: BigInt(golden.gasPrice),
  gasBudget: BigInt(golden.gasBudget),
  epoch: BigInt(golden.minEpoch),
  chainIdentifier: golden.chainIdentifier,
  nonce: golden.nonce,
}

const coinObject = (id: number, balance: bigint, coinType = suiType): SuiCoinObject => ({
  coinType,
  coinObjectId: `0x${id.toString(16).padStart(64, '0')}`,
  version: `${id}`,
  digest: '5PLj4rE6ZP1AXwT9CkyzX1zNvfSFVAKUB7T5uf5RCXvY',
  balance: balance.toString(),
})

const decode = async (bytes: Promise<Uint8Array>) => Transaction.from(await bytes).getData()

describe('buildSuiAddressBalanceTransfer', () => {
  it.each([
    ['SUI', golden.suiAddressBalanceSend],
    ['USDC', golden.usdcAddressBalanceSend],
  ])('reproduces the mainnet-simulated %s address-balance golden vector byte for byte', async (_, vector) => {
    const bytes = await buildSuiAddressBalanceTransfer({
      ...network,
      coinType: vector.coinType,
      amount: BigInt(vector.amount),
      coinInputs: [],
      withdrawAmount: BigInt(vector.amount),
      gasCoinAmount: 0n,
      gasPayment: [],
    })

    expect(toBase64(bytes)).toBe(vector.bcsBase64)
  })

  // Pins the byte layout iOS (`SuiTransactionDataParser.singleTransfer`) and
  // Android (`singleTransferOf`) co-signers parse: `redeem_funds`, a merge into
  // the owned (or gas) coin, then `SplitCoins` of exactly the amount.
  it.each([
    [
      'SUI owned coin + address balance',
      {
        coinType: suiType,
        amount: 1_000n,
        coinInputs: [coinObject(1, 400n)],
        withdrawAmount: 600n,
        gasCoinAmount: 0n,
        gasPayment: [],
      },
      'AAAEAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQEAAAAAAAAAIEEn1DY77illbmHMwDso5szD3LFwEfIsMwYaOiqlyjWRAgBYAgAAAAAAAAAHAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIDc3VpA1NVSQAAAAjoAwAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACBGNvaW4McmVkZWVtX2Z1bmRzAQcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgNzdWkDU1VJAAEBAQADAQAAAQIAAAIBAAABAQIAAQEDAgAAAAEDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKZAAAAAAAAADAxi0AAAAAAAIBNAUAAAAAAAABNQUAAAAAAAAAACA1g0qKwXykj7FKyPmcF8mHR+ld0HKUrkGkazgiRqRJm05hvAA=',
    ],
    [
      'USDC owned coin + address balance',
      {
        coinType: golden.usdcAddressBalanceSend.coinType,
        amount: 1_000_000n,
        coinInputs: [coinObject(2, 400_000n, golden.usdcAddressBalanceSend.coinType)],
        withdrawAmount: 600_000n,
        gasCoinAmount: 0n,
        gasPayment: [],
      },
      'AAAEAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgIAAAAAAAAAIEEn1DY77illbmHMwDso5szD3LFwEfIsMwYaOiqlyjWRAgDAJwkAAAAAAAAH26NGcuMMsGWx+T46tVMYdo/W/vZsFZQsn3y4RuL5AOcEdXNkYwRVU0RDAAAACEBCDwAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIEY29pbgxyZWRlZW1fZnVuZHMBB9ujRnLjDLBlsfk+OrVTGHaP1v72bBWULJ98uEbi+QDnBHVzZGMEVVNEQwABAQEAAwEAAAECAAACAQAAAQECAAEBAwIAAAABAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACmQAAAAAAAAAwMYtAAAAAAACATQFAAAAAAAAATUFAAAAAAAAAAAgNYNKisF8pI+xSsj5nBfJh0fpXdBylK5BpGs4IkakSZtOYbwA',
    ],
    [
      'SUI address balance topped up from the gas coin',
      {
        coinType: suiType,
        amount: 1_000n,
        coinInputs: [],
        withdrawAmount: 200n,
        gasCoinAmount: 800n,
        gasPayment: [coinObject(7, 5_000_000n)],
      },
      'AAADAgDIAAAAAAAAAAAHAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIDc3VpA1NVSQAAAAjoAwAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACBGNvaW4McmVkZWVtX2Z1bmRzAQcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgNzdWkDU1VJAAEBAAADAAECAAACAAEBAQABAQMCAAAAAQIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAoBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAcHAAAAAAAAACBBJ9Q2O+4pZW5hzMA7KObMw9yxcBHyLDMGGjoqpco1kQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKZAAAAAAAAADAxi0AAAAAAAA=',
    ],
  ])('reproduces the %s co-signer layout vector byte for byte', async (_, funding, bcsBase64) => {
    expect(toBase64(await buildSuiAddressBalanceTransfer({ ...network, ...funding }))).toBe(bcsBase64)
  })

  it('merges owned coins with the redeemed shortfall and sends the exact amount', async () => {
    const data = await decode(
      buildSuiAddressBalanceTransfer({
        ...network,
        coinType: suiType,
        amount: 1_000n,
        coinInputs: [coinObject(1, 400n)],
        withdrawAmount: 600n,
        gasCoinAmount: 0n,
        gasPayment: [],
      })
    )

    expect(data.inputs.map(input => input.$kind)).toEqual(['Object', 'FundsWithdrawal', 'Pure', 'Pure'])
    expect(data.inputs[1].FundsWithdrawal?.reservation).toEqual({
      $kind: 'MaxAmountU64',
      MaxAmountU64: '600',
    })
    expect(data.commands.map(command => command.$kind)).toEqual([
      'MoveCall',
      'MergeCoins',
      'SplitCoins',
      'TransferObjects',
    ])
    expect(data.commands[1].MergeCoins).toEqual({
      destination: { $kind: 'Input', Input: 0 },
      sources: [{ $kind: 'Result', Result: 0 }],
    })
    expect(data.commands[2].SplitCoins?.coin).toEqual({ $kind: 'Input', Input: 0 })
    expect(bcs.u64().parse(fromBase64(data.inputs[2].Pure?.bytes ?? ''))).toBe('1000')
    expect(data.commands[3].TransferObjects?.objects).toEqual([{ $kind: 'NestedResult', NestedResult: [2, 0] }])
    expect(data.gasData.payment).toEqual([])
    expect(data.expiration?.$kind).toBe('ValidDuring')
  })

  it('sends owned coins whole when they alone fund exactly the amount', async () => {
    const data = await decode(
      buildSuiAddressBalanceTransfer({
        ...network,
        coinType: suiType,
        amount: 1_000n,
        coinInputs: [coinObject(1, 600n), coinObject(2, 400n)],
        withdrawAmount: 0n,
        gasCoinAmount: 0n,
        gasPayment: [],
      })
    )

    expect(data.commands.map(command => command.$kind)).toEqual(['MergeCoins', 'TransferObjects'])
    expect(data.commands[1].TransferObjects?.objects).toEqual([{ $kind: 'Input', Input: 0 }])
  })

  it('splits the sent amount off owned coins that hold more than it', async () => {
    const data = await decode(
      buildSuiAddressBalanceTransfer({
        ...network,
        coinType: suiType,
        amount: 1_000n,
        coinInputs: [coinObject(1, 1_500n)],
        withdrawAmount: 0n,
        gasCoinAmount: 0n,
        gasPayment: [],
      })
    )

    expect(data.commands.map(command => command.$kind)).toEqual(['SplitCoins', 'TransferObjects'])
    expect(data.commands[0].SplitCoins?.coin).toEqual({
      $kind: 'Input',
      Input: 0,
    })
    expect(bcs.u64().parse(fromBase64(data.inputs[1].Pure?.bytes ?? ''))).toBe('1000')
  })

  it('tops up from the gas coin and keeps a gas-coin transaction on no expiration', async () => {
    const gasCoin = coinObject(7, 5_000_000n)
    const data = await decode(
      buildSuiAddressBalanceTransfer({
        ...network,
        coinType: suiType,
        amount: 1_000n,
        coinInputs: [],
        withdrawAmount: 200n,
        gasCoinAmount: 800n,
        gasPayment: [gasCoin],
      })
    )

    expect(data.commands.map(command => command.$kind)).toEqual([
      'MoveCall',
      'MergeCoins',
      'SplitCoins',
      'TransferObjects',
    ])
    expect(data.commands[1].MergeCoins).toEqual({
      destination: { $kind: 'GasCoin', GasCoin: true },
      sources: [{ $kind: 'Result', Result: 0 }],
    })
    expect(data.commands[2].SplitCoins?.coin).toEqual({
      $kind: 'GasCoin',
      GasCoin: true,
    })
    expect(bcs.u64().parse(fromBase64(data.inputs[1].Pure?.bytes ?? ''))).toBe('1000')
    expect(data.gasData.payment?.map(ref => ref.objectId)).toEqual([gasCoin.coinObjectId])
    expect(data.expiration?.$kind ?? 'None').toBe('None')
  })

  it('refuses a funding plan that sends more than it raises', async () => {
    await expect(
      buildSuiAddressBalanceTransfer({
        ...network,
        coinType: suiType,
        amount: 1_000n,
        coinInputs: [coinObject(1, 400n)],
        withdrawAmount: 599n,
        gasCoinAmount: 0n,
        gasPayment: [],
      })
    ).rejects.toThrow('funds 999 but sends 1000')
  })

  it('refuses to split a gas coin that does not exist', async () => {
    await expect(
      buildSuiAddressBalanceTransfer({
        ...network,
        coinType: suiType,
        amount: 1_000n,
        coinInputs: [],
        withdrawAmount: 0n,
        gasCoinAmount: 1_000n,
        gasPayment: [],
      })
    ).rejects.toThrow('splits the gas coin but pays gas from the address balance')
  })

  it('refuses surplus withdrawAmount that would leave an unconsumed redeemed Coin<T>', async () => {
    await expect(
      buildSuiAddressBalanceTransfer({
        ...network,
        coinType: suiType,
        amount: 1_000n,
        coinInputs: [],
        withdrawAmount: 1_500n,
        gasCoinAmount: 0n,
        gasPayment: [],
      })
    ).rejects.toThrow('withdraws more than needed')
  })

  it('refuses negative withdrawAmount that would over-transfer a coin object', async () => {
    await expect(
      buildSuiAddressBalanceTransfer({
        ...network,
        coinType: suiType,
        amount: 1_000n,
        coinInputs: [coinObject(1, 1_100n)],
        withdrawAmount: -100n,
        gasCoinAmount: 0n,
        gasPayment: [],
      })
    ).rejects.toThrow('non-negative')
  })

  it('refuses non-positive amount, gasPrice, gasBudget, or coin balance', async () => {
    await expect(
      buildSuiAddressBalanceTransfer({
        ...network,
        coinType: suiType,
        amount: 0n,
        coinInputs: [],
        withdrawAmount: 0n,
        gasCoinAmount: 0n,
        gasPayment: [],
      })
    ).rejects.toThrow('positive')
  })
})
