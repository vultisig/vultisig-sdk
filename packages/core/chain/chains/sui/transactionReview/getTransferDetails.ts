import { bcs } from '@mysten/sui/bcs'
import { fromBase64 } from '@mysten/sui/utils'

import { SuiArgument, SuiTxData } from './types'

export type SuiTransferDetails = {
  recipient?: string
  splitAmount?: string
  nativeCoin: boolean
}

type GetSuiTransferDetailsInput = {
  data: SuiTxData
  commandIndex: number
}

export const getSuiTransferDetails = ({
  data,
  commandIndex,
}: GetSuiTransferDetailsInput): SuiTransferDetails | undefined => {
  const command = data.commands[commandIndex]
  if (command?.kind !== 'TransferObjects') return undefined

  const readPure = (arg: SuiArgument, length: number) => {
    const input = arg.kind === 'Input' ? data.inputs[arg.index] : undefined
    if (input?.kind !== 'pure') return undefined
    const bytes = fromBase64(input.bytes)
    return bytes.length === length ? bytes : undefined
  }

  const address = readPure(command.address, 32)
  const recipient = address ? bcs.Address.parse(address) : undefined

  // Only infer a literal split amount when the transferred objects come from
  // the immediately preceding split. Other objects may have changed balance.
  const split = data.commands[commandIndex - 1]
  if (split?.kind !== 'SplitCoins' || command.objects.length === 0) {
    return { recipient, nativeCoin: false }
  }

  const indexes = command.objects.map(object => {
    if (object.kind === 'NestedResult' && object.commandIndex === commandIndex - 1) return object.resultIndex
    if (object.kind === 'Result' && object.index === commandIndex - 1 && split.amounts.length === 1) return 0
    return -1
  })

  if (new Set(indexes).size !== indexes.length || indexes.some(index => index < 0 || index >= split.amounts.length)) {
    return { recipient, nativeCoin: false }
  }

  let splitAmount = 0n
  for (const index of indexes) {
    const bytes = readPure(split.amounts[index], 8)
    if (!bytes) return { recipient, nativeCoin: false }
    splitAmount += BigInt(bcs.u64().parse(bytes))
  }
  return { recipient, splitAmount: splitAmount.toString(), nativeCoin: split.coin.kind === 'GasCoin' }
}
