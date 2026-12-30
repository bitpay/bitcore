import BitcoreLibCash from '@bitpay-labs/bitcore-lib-cash';
import { AbstractBitcoreLibDeriver } from '../btc';

export class BchDeriver extends AbstractBitcoreLibDeriver {
  bitcoreLib = BitcoreLibCash;

  getAddress(network: string, pubKey: string | string[], addressType: string, minSigners?: number) {
    pubKey = Array.isArray(pubKey) ? pubKey : [pubKey];
    if (pubKey.length > 1) {
      return this.bitcoreLib.Address.createMultisig(pubKey, minSigners, network, null, addressType).toString();
    }
    pubKey = new this.bitcoreLib.PublicKey(pubKey);
    return new this.bitcoreLib.Address(pubKey, network, addressType).toString(true);
  }
}
