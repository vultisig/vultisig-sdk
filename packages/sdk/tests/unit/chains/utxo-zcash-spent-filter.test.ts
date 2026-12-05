import { afterEach, describe, expect, it, vi } from 'vitest'

import { getUtxoBalance, getUtxos } from '../../../src/chains/utxo/rpc'

const ADDRESS = 't1KfwsnwJeNRVjQGBDZhwKskpQbih2qx5Ua'
const NODE_URL = 'https://api.vultisig.com/zcash/'

const row = (hash: string, value: number) => ({ block_id: 3_000_000, transaction_hash: hash, index: 0, value })

const blockchairPage = {
  data: {
    [ADDRESS]: {
      address: { balance: 970_000, unspent_output_count: 2 },
      utxo: [row('unspent', 70_000), row('spent', 900_000)],
    },
  },
}

const nodeCalls: unknown[] = []

function mockFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== NODE_URL) {
        return new Response(JSON.stringify(blockchairPage), { status: 200 })
      }
      const calls = JSON.parse(String(init?.body)) as { id: number; params: [string, number] }[]
      nodeCalls.push(calls)
      const replies = calls.map(({ id, params: [hash] }) => ({
        jsonrpc: '1.0',
        id,
        result: hash === 'spent' ? null : { value: 0.0007 },
      }))
      return new Response(JSON.stringify(replies), { status: 200 })
    })
  )
}

describe('Blockchair-backed UTXO helpers drop Zcash outputs the node reports spent', () => {
  afterEach(() => {
    nodeCalls.length = 0
    vi.unstubAllGlobals()
  })

  it('getUtxos keeps only the unspent Zcash output', async () => {
    mockFetch()
    const utxos = await getUtxos({
      chain: 'Zcash',
      address: ADDRESS,
      apiUrl: 'https://api.vultisig.com/blockchair/zcash',
      apiUrlKind: 'blockchair',
    })

    expect(utxos).toEqual([{ hash: 'unspent', index: 0, value: 70_000n }])
    expect(nodeCalls).toHaveLength(1)
  })

  it('getUtxoBalance sums the checked set instead of the aggregate', async () => {
    mockFetch()
    const balance = await getUtxoBalance({
      chain: 'Zcash',
      address: ADDRESS,
      apiUrl: 'https://api.vultisig.com/blockchair/zcash',
      apiUrlKind: 'blockchair',
    })

    expect(balance).toBe(70_000n)
  })

  it('leaves other chains unchecked', async () => {
    mockFetch()
    const utxos = await getUtxos({
      chain: 'Litecoin',
      address: ADDRESS,
      apiUrl: 'https://api.vultisig.com/blockchair/litecoin',
      apiUrlKind: 'blockchair',
    })

    expect(utxos).toHaveLength(2)
    expect(nodeCalls).toHaveLength(0)
  })
})
