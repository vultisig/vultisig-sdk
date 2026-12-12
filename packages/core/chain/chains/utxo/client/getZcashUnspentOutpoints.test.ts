import { rootApiUrl } from '@vultisig/core-config'
import { queryUrl } from '@vultisig/lib-utils/query/queryUrl'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getZcashUnspentOutpoints } from './getZcashUnspentOutpoints'

vi.mock('@vultisig/lib-utils/query/queryUrl', () => ({
  queryUrl: vi.fn(),
}))

type RpcRequest = { id: number; method: string; params: [string, number] }

const outpoint = (index: number) => ({ hash: `tx-${index}`, index })

const unspentResult = { bestblock: 'block', confirmations: 1, value: 0.5, scriptPubKey: {} }

const requestsOfCall = (call: number) => vi.mocked(queryUrl).mock.calls[call][1]?.body as RpcRequest[]

describe('getZcashUnspentOutpoints', () => {
  beforeEach(() => {
    vi.mocked(queryUrl).mockReset()
  })

  it('keeps object results and drops null results', async () => {
    vi.mocked(queryUrl).mockResolvedValueOnce([
      { jsonrpc: '1.0', result: null, id: 0 },
      { jsonrpc: '1.0', result: unspentResult, id: 1 },
    ])

    await expect(getZcashUnspentOutpoints([outpoint(0), outpoint(1)])).resolves.toEqual(new Set(['tx-1:1']))
    expect(queryUrl).toHaveBeenCalledWith(`${rootApiUrl}/zcash/`, {
      body: [
        { jsonrpc: '1.0', id: 0, method: 'gettxout', params: ['tx-0', 0] },
        { jsonrpc: '1.0', id: 1, method: 'gettxout', params: ['tx-1', 1] },
      ],
    })
  })

  it('sends batches of 100 with ids by position within each batch', async () => {
    vi.mocked(queryUrl).mockImplementation(async (_url, options) =>
      (options?.body as RpcRequest[]).map(({ id }) => ({ result: unspentResult, id }))
    )
    const outpoints = Array.from({ length: 250 }, (_, index) => outpoint(index))

    const unspent = await getZcashUnspentOutpoints(outpoints)

    expect(unspent.size).toBe(250)
    expect([0, 1, 2].map(call => requestsOfCall(call).length)).toEqual([100, 100, 50])
    const lastBatch = requestsOfCall(2)
    expect(lastBatch.map(({ id }) => id)).toEqual(Array.from({ length: 50 }, (_, id) => id))
    expect(lastBatch[0].params).toEqual(['tx-200', 200])
  })

  it('matches out-of-order replies by id', async () => {
    vi.mocked(queryUrl).mockResolvedValueOnce([
      { result: unspentResult, id: 2 },
      { result: null, id: 0 },
      { result: unspentResult, id: 1 },
    ])

    await expect(getZcashUnspentOutpoints([outpoint(0), outpoint(1), outpoint(2)])).resolves.toEqual(
      new Set(['tx-1:1', 'tx-2:2'])
    )
  })

  it('rejects on a transport failure', async () => {
    vi.mocked(queryUrl).mockRejectedValueOnce(new Error('HTTP 502'))

    await expect(getZcashUnspentOutpoints([outpoint(0)])).rejects.toThrow('HTTP 502')
  })

  it.each([
    ['a missing reply', [{ result: unspentResult, id: 0 }]],
    [
      'a duplicate id',
      [
        { result: null, id: 0 },
        { result: null, id: 1 },
        { result: unspentResult, id: 0 },
      ],
    ],
    [
      'an out-of-range id',
      [
        { result: null, id: 0 },
        { result: null, id: 1 },
        { result: unspentResult, id: 2 },
      ],
    ],
    [
      'a missing id',
      [
        { result: unspentResult, id: 0 },
        { result: unspentResult, id: null },
      ],
    ],
    [
      'an rpc error',
      [
        { result: unspentResult, id: 0 },
        { result: null, error: { code: -8, message: 'boom' }, id: 1 },
      ],
    ],
    [
      'a false result',
      [
        { result: unspentResult, id: 0 },
        { result: false, id: 1 },
      ],
    ],
    [
      'an array result',
      [
        { result: unspentResult, id: 0 },
        { result: [], id: 1 },
      ],
    ],
    [
      'a string result',
      [
        { result: unspentResult, id: 0 },
        { result: 'unspent', id: 1 },
      ],
    ],
    [
      'an object result without a value',
      [
        { result: unspentResult, id: 0 },
        { result: {}, id: 1 },
      ],
    ],
    ['a non-array body', { result: unspentResult, id: 0 }],
  ])('rejects %s', async (_, replies) => {
    vi.mocked(queryUrl).mockResolvedValueOnce(replies)

    await expect(getZcashUnspentOutpoints([outpoint(0), outpoint(1)])).rejects.toThrow()
  })
})
