import { rootApiUrl } from '@vultisig/core-config'
import { toBatches } from '@vultisig/lib-utils/array/toBatches'
import { queryUrl } from '@vultisig/lib-utils/query/queryUrl'

const zcashRpcUrl = `${rootApiUrl}/zcash/`

/** Outpoints per `gettxout` batch. The proxy serves 500 and fails at 1000. */
const zcashGettxoutBatchSize = 100

type ZcashOutpoint = { hash: string; index: number }

const zcashOutpointKey = ({ hash, index }: ZcashOutpoint) => `${hash}:${index}`

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const toRequest = ({ hash, index }: ZcashOutpoint, id: number) => ({
  jsonrpc: '1.0',
  id,
  method: 'gettxout',
  params: [hash, index],
})

/** A `null` result with no error is spent (mempool spends included); an output object is unspent. */
const unspentInBatch = (batch: ZcashOutpoint[], replies: unknown): ZcashOutpoint[] => {
  if (!Array.isArray(replies)) {
    throw new Error('Zcash gettxout batch reply is not an array')
  }

  const isUnspentById = new Map<number, boolean>()
  for (const reply of replies) {
    if (!isPlainObject(reply)) {
      throw new Error('Zcash gettxout reply is not an object')
    }

    const { id, result, error } = reply
    if (error) {
      throw new Error(`Zcash gettxout RPC error: ${JSON.stringify(error)}`)
    }

    if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id >= batch.length || isUnspentById.has(id)) {
      throw new Error(`Zcash gettxout reply has an unmatched id: ${JSON.stringify(id)}`)
    }

    if (result !== null && !(isPlainObject(result) && typeof result.value === 'number')) {
      throw new Error(`Zcash gettxout reply ${id} has an invalid result`)
    }

    isUnspentById.set(id, result !== null)
  }

  return batch.filter((_, id) => {
    const isUnspent = isUnspentById.get(id)
    if (isUnspent === undefined) {
      throw new Error(`Zcash gettxout batch is missing a reply for id ${id}`)
    }
    return isUnspent
  })
}

/**
 * Returns the keys (`${hash}:${index}`) of the outpoints the node reports unspent.
 * Throws on any transport or RPC error, or a batch that does not answer every call exactly once.
 */
export const getZcashUnspentOutpoints = async (outpoints: ZcashOutpoint[]): Promise<Set<string>> => {
  const unspent = new Set<string>()

  for (const batch of toBatches(outpoints, zcashGettxoutBatchSize)) {
    const replies = await queryUrl<unknown>(zcashRpcUrl, { body: batch.map(toRequest) })
    for (const outpoint of unspentInBatch(batch, replies)) {
      unspent.add(zcashOutpointKey(outpoint))
    }
  }

  return unspent
}

/**
 * Keeps the outputs the node reports unspent. Blockchair's Zcash address index keeps listing outputs
 * it marks spent elsewhere, so the node decides.
 */
export const keepZcashUnspent = async <T extends ZcashOutpoint>(utxos: T[]): Promise<T[]> => {
  if (utxos.length === 0) {
    return utxos
  }

  const unspent = await getZcashUnspentOutpoints(utxos)
  return utxos.filter(utxo => unspent.has(zcashOutpointKey(utxo)))
}
