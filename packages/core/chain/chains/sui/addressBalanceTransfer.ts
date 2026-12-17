import { Transaction, type TransactionObjectArgument } from '@mysten/sui/transactions'
import { normalizeStructTag, SUI_TYPE_ARG } from '@mysten/sui/utils'

import type { SuiCoinObject } from './listAllCoins'

/** Where a SIP-58 transfer takes the funds it sends, and what pays its gas. */
export type SuiAddressBalanceFunding = {
  /** Owned `Coin<coinType>` objects merged into the sent coin. */
  coinInputs: SuiCoinObject[]
  /** Amount redeemed from the sender's `coinType` address balance; `0n` for none. */
  withdrawAmount: bigint
  /** Native SUI only: amount split off the gas coin into the sent coin; `0n` for none. */
  gasCoinAmount: bigint
  /** Gas coin objects; empty pays gas from the sender's SUI address balance. */
  gasPayment: SuiCoinObject[]
}

type BuildSuiAddressBalanceTransferInput = SuiAddressBalanceFunding & {
  sender: string
  recipient: string
  coinType: string
  amount: bigint
  gasPrice: bigint
  gasBudget: bigint
  /** Current epoch; the transaction is valid for this epoch and the next. */
  epoch: bigint
  /** Base58 genesis checkpoint digest of the network. */
  chainIdentifier: string
  /** u32 that keeps two otherwise identical transfers from replaying each other. */
  nonce: number
}

const sumBalances = (coins: readonly SuiCoinObject[]): bigint =>
  coins.reduce((total, { balance }) => total + BigInt(balance), 0n)

const toObjectRef = ({ coinObjectId, version, digest }: SuiCoinObject) => ({
  objectId: coinObjectId,
  version,
  digest,
})

/**
 * Builds the BCS `TransactionData` of a transfer that spends SIP-58 address
 * balances (`0x2::coin::redeem_funds` over a `FundsWithdrawal` input), which
 * WalletCore's `Pay` / `PaySui` cannot express.
 *
 * A gas coin version-locks the transaction against replay; with gas paid from
 * the address balance there is none, so `TransactionExpiration::ValidDuring`
 * bounds it to the current and next epoch instead (as `@mysten/sui` does when
 * it resolves an empty gas payment).
 */
export const buildSuiAddressBalanceTransfer = async ({
  sender,
  recipient,
  coinType,
  amount,
  coinInputs,
  withdrawAmount,
  gasCoinAmount,
  gasPayment,
  gasPrice,
  gasBudget,
  epoch,
  chainIdentifier,
  nonce,
}: BuildSuiAddressBalanceTransferInput): Promise<Uint8Array> => {
  if (amount <= 0n) {
    throw new Error(`Sui address-balance transfer amount must be positive, got ${amount}`)
  }
  if (withdrawAmount < 0n || gasCoinAmount < 0n) {
    throw new Error('Sui address-balance transfer funding amounts must be non-negative')
  }
  if (gasPrice <= 0n || gasBudget <= 0n) {
    throw new Error('Sui address-balance transfer gasPrice and gasBudget must be positive')
  }
  if (
    coinInputs.some(({ balance }) => BigInt(balance) <= 0n) ||
    gasPayment.some(({ balance }) => BigInt(balance) <= 0n)
  ) {
    throw new Error('Sui address-balance transfer coin object balances must be positive')
  }
  const funded = sumBalances(coinInputs) + withdrawAmount + gasCoinAmount
  if (funded < amount) {
    throw new Error(`Sui address-balance transfer funds ${funded} but sends ${amount}`)
  }
  if (withdrawAmount > 0n && funded > amount) {
    throw new Error(`Sui address-balance transfer withdraws more than needed: funded ${funded} for ${amount}`)
  }
  if (gasCoinAmount > 0n && gasPayment.length === 0) {
    throw new Error('Sui address-balance transfer splits the gas coin but pays gas from the address balance')
  }
  if (gasCoinAmount > 0n && normalizeStructTag(coinType) !== normalizeStructTag(SUI_TYPE_ARG)) {
    throw new Error(`Sui address-balance transfer cannot split GasCoin for non-SUI coinType ${coinType}`)
  }

  const tx = new Transaction()
  tx.setSender(sender)

  const ownedCoins = coinInputs.map(coin => tx.objectRef(toObjectRef(coin)))
  const redeemed =
    withdrawAmount > 0n
      ? [
          tx.moveCall({
            target: '0x2::coin::redeem_funds',
            typeArguments: [coinType],
            arguments: [tx.withdrawal({ amount: withdrawAmount, type: coinType })],
          }),
        ]
      : []

  const mergeInto = ({
    coin,
    merged,
  }: {
    coin: TransactionObjectArgument
    merged: TransactionObjectArgument[]
  }): TransactionObjectArgument => {
    if (merged.length > 0) {
      tx.mergeCoins(coin, merged)
    }
    return coin
  }

  const splitAmountOff = (input: { coin: TransactionObjectArgument; merged: TransactionObjectArgument[] }) =>
    tx.splitCoins(mergeInto(input), [amount])[0]

  // Co-signers verify the amount from the signed bytes, and an owned coin's
  // object ref does not carry its balance. So every source is merged into one
  // coin (the gas coin when topping up from it) and exactly `amount` is split
  // off it, which iOS and Android co-signers can read. Two layouts send a coin
  // whole instead: a bare redeemed coin, whose `FundsWithdrawal` states its
  // amount, and owned coins that alone fund exactly `amount` — no withdrawal
  // proves their type to a co-signer either way, and a split would only leave
  // an empty coin behind.
  const [ownedTarget, ...otherOwned] = ownedCoins
  const sendsOwnedCoinsWhole = withdrawAmount === 0n && gasCoinAmount === 0n && funded === amount
  const sent =
    gasCoinAmount > 0n
      ? splitAmountOff({ coin: tx.gas, merged: [...redeemed, ...ownedCoins] })
      : ownedTarget
        ? sendsOwnedCoinsWhole
          ? mergeInto({ coin: ownedTarget, merged: otherOwned })
          : splitAmountOff({ coin: ownedTarget, merged: [...redeemed, ...otherOwned] })
        : redeemed[0]
  if (!sent) {
    throw new Error('Sui address-balance transfer has no funding source')
  }
  tx.transferObjects([sent], recipient)

  tx.setGasPayment(gasPayment.map(toObjectRef))
  tx.setGasOwner(sender)
  tx.setGasPrice(gasPrice)
  tx.setGasBudget(gasBudget)

  if (gasPayment.length === 0) {
    tx.setExpiration({
      ValidDuring: {
        minEpoch: epoch.toString(),
        maxEpoch: (epoch + 1n).toString(),
        minTimestamp: null,
        maxTimestamp: null,
        chain: chainIdentifier,
        nonce,
      },
    })
  }

  return tx.build()
}
