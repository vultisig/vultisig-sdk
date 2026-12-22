import { WalletCore } from '@trustwallet/wallet-core'
import { shouldBePresent } from '@vultisig/lib-utils/assert/shouldBePresent'

type DeriveSolanaAddressWithPhantomPathInput = {
  mnemonic: string
  walletCore: WalletCore
}

export const phantomSolanaPath = "m/44'/501'/0'/0'"

export const deriveSolanaAddressWithPhantomPath = ({
  mnemonic,
  walletCore,
}: DeriveSolanaAddressWithPhantomPathInput): string => {
  const hdWallet = shouldBePresent(walletCore.HDWallet.createWithMnemonic(mnemonic, ''), 'HDWallet')

  const coinType = walletCore.CoinType.solana
  const privateKey = shouldBePresent(hdWallet.getKey(coinType, phantomSolanaPath), 'Solana private key')
  const publicKey = privateKey.getPublicKeyEd25519()
  const address = walletCore.CoinTypeExt.deriveAddressFromPublicKey(coinType, publicKey)

  privateKey.delete()
  publicKey.delete()
  hdWallet.delete()

  return address
}
