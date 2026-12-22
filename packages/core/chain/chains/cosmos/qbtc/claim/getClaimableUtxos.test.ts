import { afterEach, describe, expect, it, vi } from 'vitest'

import { getClaimableUtxos, getQbtcClaimUtxos } from './getClaimableUtxos'

const btcAddress = 'bc1qrncuculen6deh35at408fv95ng9kx3ve70gjjx'
const txid = 'a'.repeat(64)
const otherTxid = 'b'.repeat(64)
const spentTxid = 'c'.repeat(64)

type Utxo = {
  txid: string
  index: number
  value: number
  blockHeight: number
}

type ChainRecord = {
  height?: string
  entitlement?: string
  address?: string
}

type MockChainInput = {
  utxos: Utxo[]
  records?: Record<string, ChainRecord>
  lastProcessed?: string
  minConfirmations?: string
  disabled?: boolean
  snapshotLoaded?: boolean
  missingStatus?: number
  address?: string
}

const pending = { txid, index: 0, value: 3716, blockHeight: -1 }
const confirmed = { txid: otherTxid, index: 1, value: 365, blockHeight: 950000 }
const ok = (body: unknown) => Response.json(body)

const mockChain = ({
  utxos,
  records = {},
  lastProcessed = '950100',
  minConfirmations = '144',
  disabled = false,
  snapshotLoaded = true,
  missingStatus = 404,
  address = btcAddress,
}: MockChainInput) => {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    const { pathname } = url
    if (pathname.includes('/dashboards/address/')) {
      return ok({
        data: {
          [address]: {
            transactions: [...utxos.map(u => u.txid), spentTxid],
            utxo: utxos.map(({ txid: transaction_hash, index, value, blockHeight: block_id }) => ({
              transaction_hash,
              index,
              value,
              block_id,
            })),
          },
        },
        context: { state: 950105 },
      })
    }
    if (pathname.endsWith('/last_processed_block')) return ok({ height: lastProcessed })
    if (pathname.endsWith('/MinUtxoConfirmationBlocks')) return ok({ param: { value: minConfirmations } })
    if (pathname.endsWith('/ClaimWithProofDisabled')) return ok({ param: { value: disabled ? '1' : '0' } })
    if (pathname.endsWith('/abci_query')) {
      const key = Buffer.from(url.searchParams.get('data') ?? '', 'base64')
      if (key.toString() === 'genesis_chunks_loaded') {
        return ok({ code: 0, value: Buffer.alloc(8).toString('base64') })
      }
      expect(key).toEqual(Buffer.concat([Buffer.from('genesis_chunk_hashes'), Buffer.alloc(8)]))
      return ok({ code: 0, value: snapshotLoaded ? null : Buffer.alloc(32, 1).toString('base64') })
    }
    const output = utxos.find(u => pathname.endsWith(`/qbtc/v1/utxo/${u.txid}/${u.index}`))
    if (!output) throw new Error(`Unexpected request: ${url}`)
    const record = records[output.txid]
    if (!record) {
      if (missingStatus === 500) {
        return Response.json(
          {
            code: 2,
            message: `codespace sdk code 22: key not found: UTXO not found: txid=${output.txid} vout=${output.index}`,
          },
          { status: 500 }
        )
      }
      return new Response(null, { status: missingStatus })
    }
    return ok({
      utxo: {
        txid: output.txid,
        vout: output.index,
        block_height: record.height,
        entitled_amount: record.entitlement,
        script_pub_key: { address: record.address ?? btcAddress },
      },
    })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => vi.unstubAllGlobals())

describe('QBTC claim availability', () => {
  it('uses the QBTC processed height and actual governance minimum to compute the wait', async () => {
    mockChain({ utxos: [confirmed], records: { [otherTxid]: { height: '950000', entitlement: '365' } } })
    const result = await getQbtcClaimUtxos({ btcAddress })
    expect(result.lastProcessedBlock).toBe('950100')
    expect(result.bitcoinTip).toBe(950105)
    expect(result.utxos[0]).toMatchObject({
      state: 'waiting',
      blocksRemaining: 44,
      etaSeconds: 26400,
      claimableAtProcessedHeight: '950144',
    })
    expect(await getClaimableUtxos({ btcAddress })).toEqual([])
  })

  it('becomes claimable at the exact threshold using a governance override', async () => {
    mockChain({
      utxos: [confirmed],
      records: { [otherTxid]: { height: '950000', entitlement: '200' } },
      minConfirmations: '100',
    })
    expect(await getClaimableUtxos({ btcAddress })).toEqual([{ txid: otherTxid, vout: 1, amount: 200 }])
    expect((await getQbtcClaimUtxos({ btcAddress })).utxos[0]).toMatchObject({
      amount: 200,
      bitcoinAmount: 365,
      state: 'claimable',
    })
  })

  it('trusts a registered genesis UTXO over an unconfirmed Bitcoin explorer result', async () => {
    mockChain({ utxos: [pending], records: { [txid]: { entitlement: '3716' } } })
    expect((await getQbtcClaimUtxos({ btcAddress })).utxos[0]).toMatchObject({ state: 'claimable', amount: 3716 })
  })

  it('skips the confirmation threshold when the governance minimum is disabled', async () => {
    mockChain({
      utxos: [confirmed],
      records: { [otherTxid]: { height: '950104', entitlement: '365' } },
      minConfirmations: '0',
    })
    expect((await getQbtcClaimUtxos({ btcAddress })).utxos[0].state).toBe('claimable')
  })

  it.each([404, 500])(
    'estimates the wait for unindexed outputs (HTTP %s) without using spent transaction history',
    async missingStatus => {
      const fetch = mockChain({ utxos: [pending, confirmed], missingStatus, lastProcessed: '949996' })
      expect((await getQbtcClaimUtxos({ btcAddress })).utxos).toEqual([
        { txid, vout: 0, blockHeight: -1, bitcoinAmount: 3716, amount: 3716, state: 'not-indexed' },
        {
          txid: otherTxid,
          vout: 1,
          blockHeight: 950000,
          bitcoinAmount: 365,
          amount: 365,
          state: 'not-indexed',
          blocksRemaining: 148,
          etaSeconds: 88800,
          claimableAtProcessedHeight: '950144',
        },
      ])
      expect(fetch.mock.calls.some(([input]) => String(input).includes(spentTxid))).toBe(false)
      expect(await getClaimableUtxos({ btcAddress })).toEqual([])
    }
  )

  it('does not make a missing output claimable even if its estimated threshold has passed', async () => {
    mockChain({ utxos: [confirmed], lastProcessed: '950200' })
    const { utxos } = await getQbtcClaimUtxos({ btcAddress })
    expect(utxos[0]).toMatchObject({ state: 'not-indexed' })
    expect(utxos[0].blocksRemaining).toBeUndefined()
  })

  it.each([
    { disabled: true, state: 'claims-disabled' },
    { snapshotLoaded: false, state: 'snapshot-loading' },
  ])('blocks claims when the chain gate is $state', async ({ state, ...options }) => {
    mockChain({ utxos: [confirmed], records: { [otherTxid]: { height: '0', entitlement: '365' } }, ...options })
    expect((await getQbtcClaimUtxos({ btcAddress })).utxos[0].state).toBe(state)
    expect(await getClaimableUtxos({ btcAddress })).toEqual([])
  })

  it('marks zero or omitted entitlement as permanently ineligible', async () => {
    mockChain({ utxos: [pending, confirmed], records: { [txid]: { entitlement: '0' }, [otherTxid]: {} } })
    const { utxos } = await getQbtcClaimUtxos({ btcAddress })
    expect(utxos.map(u => [u.state, u.amount])).toEqual([
      ['not-entitled', 0],
      ['not-entitled', 0],
    ])
    expect(await getClaimableUtxos({ btcAddress })).toEqual([])
  })

  it('rejects a registered output at another address and unsupported Bitcoin address types', async () => {
    mockChain({ utxos: [confirmed], records: { [otherTxid]: { entitlement: '365', address: 'different' } } })
    expect((await getQbtcClaimUtxos({ btcAddress })).utxos[0].state).toBe('invalid-address')
    const p2sh = '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'
    mockChain({ address: p2sh, utxos: [confirmed], records: { [otherTxid]: { entitlement: '365', address: p2sh } } })
    expect(await getClaimableUtxos({ btcAddress: p2sh })).toEqual([])
  })

  it('propagates unexpected server failures', async () => {
    mockChain({ utxos: [confirmed], missingStatus: 503 })
    await expect(getQbtcClaimUtxos({ btcAddress })).rejects.toThrow(/Failed to verify UTXO/)
  })
})
