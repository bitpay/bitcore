import BitcoreLibCash from '@bitpay-labs/bitcore-lib-cash';
import { AbstractBitcoreLibDeriver } from '../btc';

export class BchDeriver extends AbstractBitcoreLibDeriver {
  bitcoreLib = BitcoreLibCash;

  getAddress(network: string, pubKey: string | string[], addressType: string, minSigners?: number) {
    const pubKeys = Array.isArray(pubKey) ? pubKey : [pubKey];
    if (pubKeys.length > 1) {
      return this.bitcoreLib.Address.createMultisig(pubKeys, minSigners, network).toString(true);
    }
    return new this.bitcoreLib.Address(new this.bitcoreLib.PublicKey(pubKeys[0]), network, addressType).toString(true);
  }
}
