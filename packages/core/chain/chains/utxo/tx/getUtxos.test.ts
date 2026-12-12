import { Chain } from '@vultisig/core-chain/Chain'
import { getDashUtxos } from '@vultisig/core-chain/chains/utxo/client/getDashUtxos'
import { getUtxoAddressInfo } from '@vultisig/core-chain/chains/utxo/client/getUtxoAddressInfo'
import { queryUrl } from '@vultisig/lib-utils/query/queryUrl'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getUtxos } from './getUtxos'

vi.mock('@vultisig/core-chain/chains/utxo/client/getDashUtxos', () => ({
  getDashUtxos: vi.fn(),
}))

vi.mock('@vultisig/core-chain/chains/utxo/client/getUtxoAddressInfo', () => ({
  getUtxoAddressInfo: vi.fn(),
}))

vi.mock('@vultisig/lib-utils/query/queryUrl', () => ({
  queryUrl: vi.fn(),
}))

const address = 'bc1qsource'
const zcashAddress = 't1zcash'

const makeUtxo = (
  overrides: Partial<{
    block_id: number
    index: number
    is_spendable: boolean
    value: number
  }> = {}
) =>
  ({
    block_id: 100,
    transaction_hash: `tx-${overrides.index ?? 0}`,
    index: 0,
    value: 10_000,
    value_usd: 1,
    recipient: address,
    script_hex: '0014',
    is_from_coinbase: false,
    is_spendable: true,
    ...overrides,
  }) as const

describe('getUtxos', () => {
  beforeEach(() => {
    vi.mocked(getDashUtxos).mockReset()
    vi.mocked(getUtxoAddressInfo).mockReset()
    vi.mocked(queryUrl).mockReset()
  })

  it('keeps only spendable confirmed non-dust UTXOs', async () => {
    vi.mocked(getUtxoAddressInfo).mockResolvedValue({
      data: {
        [address]: {
          address: { balance: 20_000 },
          utxo: [
            makeUtxo({ index: 0, value: 10_000, is_spendable: undefined }),
            makeUtxo({ index: 1, value: 546 }),
            makeUtxo({ index: 2, is_spendable: false }),
            makeUtxo({ index: 3, block_id: 0 }),
            makeUtxo({ index: 4, block_id: -1 }),
          ],
        },
      },
    })

    await expect(getUtxos({ chain: Chain.Bitcoin, address })).resolves.toEqual([
      {
        hash: 'tx-0',
        amount: 10_000n,
        index: 0,
      },
    ])
    expect(queryUrl).not.toHaveBeenCalled()
  })

  it('drops Zcash UTXOs the node reports spent', async () => {
    vi.mocked(getUtxoAddressInfo).mockResolvedValue({
      data: {
        [zcashAddress]: {
          address: { balance: 20_000 },
          utxo: [makeUtxo({ index: 0 }), makeUtxo({ index: 1 })],
        },
      },
    })
    vi.mocked(queryUrl).mockResolvedValue([
      { jsonrpc: '1.0', result: null, id: 0 },
      { jsonrpc: '1.0', result: { value: 0.0001 }, id: 1 },
    ])

    await expect(getUtxos({ chain: Chain.Zcash, address: zcashAddress })).resolves.toEqual([
      { hash: 'tx-1', amount: 10_000n, index: 1 },
    ])
    expect(queryUrl).toHaveBeenCalledTimes(1)
  })

  it('skips the node when no Zcash UTXO survives the filter', async () => {
    vi.mocked(getUtxoAddressInfo).mockResolvedValue({
      data: {
        [zcashAddress]: {
          address: { balance: 10_000 },
          utxo: [makeUtxo({ index: 0, block_id: 0 })],
        },
      },
    })

    await expect(getUtxos({ chain: Chain.Zcash, address: zcashAddress })).resolves.toEqual([])
    expect(queryUrl).not.toHaveBeenCalled()
  })

  it('rejects when the Zcash node lookup fails', async () => {
    vi.mocked(getUtxoAddressInfo).mockResolvedValue({
      data: {
        [zcashAddress]: {
          address: { balance: 10_000 },
          utxo: [makeUtxo({ index: 0 })],
        },
      },
    })
    vi.mocked(queryUrl).mockRejectedValue(new Error('node down'))

    await expect(getUtxos({ chain: Chain.Zcash, address: zcashAddress })).rejects.toThrow('node down')
  })

  it('keeps Dash on its dedicated RPC path', async () => {
    vi.mocked(getDashUtxos).mockResolvedValue([{ hash: 'dash-tx', amount: 2_000n, index: 1 }])

    await expect(getUtxos({ chain: Chain.Dash, address: 'Xdash' })).resolves.toEqual([
      { hash: 'dash-tx', amount: 2_000n, index: 1 },
    ])
    expect(getUtxoAddressInfo).not.toHaveBeenCalled()
  })
})
