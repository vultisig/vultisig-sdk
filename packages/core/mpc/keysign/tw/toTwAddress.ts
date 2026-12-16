import { Chain } from '@vultisig/core-chain/Chain'
import { getCoinType } from '@vultisig/core-chain/coin/coinType'
import { shouldBePresent } from '@vultisig/lib-utils/assert/shouldBePresent'
import { WalletCore } from '@trustwallet/wallet-core'

type ToTwAddressInput = {
  address: string
  walletCore: WalletCore
  chain: Chain
}

export const toTwAddress = ({ address, walletCore, chain }: ToTwAddressInput) => {
  const coinType = getCoinType({
    walletCore,
    chain,
  })

  if (chain === Chain.MayaChain) {
    return shouldBePresent(walletCore.AnyAddress.createBech32(address, coinType, 'maya'), 'MayaChain address').data()
  }

  return shouldBePresent(walletCore.AnyAddress.createWithString(address, coinType), `${chain} address`).data()
}
