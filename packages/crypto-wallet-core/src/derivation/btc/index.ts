import BitcoreLib from '@bitpay-labs/bitcore-lib';
import $ from 'preconditions';
import type { IDeriver } from '../../types/derivation';

const $ = BitcoreLib.util.preconditions;

export abstract class AbstractBitcoreLibDeriver implements IDeriver {
  public abstract bitcoreLib;

  deriveAddress(network, xpubKey, addressIndex, isChange, addressType, minSigners) {
    const changeNum = isChange ? 1 : 0;
    const path = `m/${changeNum}/${addressIndex}`;
    return this.deriveAddressWithPath(network, xpubKey, path, addressType, minSigners);
  }

  derivePrivateKey(network, xprivKey, addressIndex, isChange, addressType) {
    const changeNum = isChange ? 1 : 0;
    const path = `m/${changeNum}/${addressIndex}`;
    return this.derivePrivateKeyWithPath(network, xprivKey, path, addressType);
  }

  deriveAddressWithPath(network: string, xpubKey: string | string[], path: string, addressType: string, minSigners?: number) {
    if (!Array.isArray(xpubKey)) {
      xpubKey = [xpubKey];
      minSigners = 1;
    }
    $.checkArgument(minSigners == null || (minSigners > 0 && minSigners <= xpubKey.length), `minSigners must be >0 and <= the number of xpub keys (${xpubKey.length}). Got: ${minSigners}`);

    const publicKeys = xpubKey.map(xpub => new this.bitcoreLib.HDPublicKey(xpub, network).derive(path).publicKey);
    return this.getAddress(network, publicKeys, addressType, minSigners);
  }

  derivePrivateKeyWithPath(network: string, xprivKey: string, path: string, addressType: string) {
    const xpriv = new this.bitcoreLib.HDPrivateKey(xprivKey, network);
    const privKey = xpriv.deriveChild(path).privateKey;
    const pubKey = privKey.publicKey;
    const address = this.getAddress(network, pubKey, addressType);
    return { address, privKey: privKey.toString(), pubKey: pubKey.toString(), path };
  }

  getAddress(network: string, pubKey: string | string[], addressType: string, minSigners?: number) {
    pubKey = Array.isArray(pubKey) ? pubKey : [pubKey];
    if (pubKey.length > 1) {
      return this.bitcoreLib.Address.createMultisig(pubKey, minSigners, network, null, addressType).toString();
    }
    pubKey = new this.bitcoreLib.PublicKey(pubKey);
    return new this.bitcoreLib.Address(pubKey, network, addressType).toString();
  }

  getPublicKey(network: string, privKey: Buffer): string {
    if (!Buffer.isBuffer(privKey)) {
      throw new Error('Expected privKey to be a Buffer');
    }
    // Force compressed pubkey (buffer does not encode compression flag)
    const bn = this.bitcoreLib.crypto.BN.fromBuffer(privKey);
    const key = new this.bitcoreLib.PrivateKey({ bn, network, compressed: true });
    return key.publicKey.toString();
  }

  /**
   * @returns {Buffer} raw secpk1 private key buffer (32 bytes, big-endian)
   * @throws {Error} If privKey is not a Buffer (planned forwards compatibility) or string. Propagates all other errors
   */
  privateKeyToBuffer(privKey: Buffer | string): Buffer {
    if (Buffer.isBuffer(privKey)) return privKey; // forward compatibility
    if (typeof privKey !== 'string') throw new Error(`Expected key to be a string, got ${typeof privKey}`);

    const key = new this.bitcoreLib.PrivateKey(privKey);
    return key.toBuffer();
  }

  bufferToPrivateKey_TEMP(buf: Buffer, network: string): string {
    // force compressed WIF without mutating instances
    const bn = this.bitcoreLib.crypto.BN.fromBuffer(buf);
    const key = new this.bitcoreLib.PrivateKey({ bn, network, compressed: true });
    return key.toWIF();
  }
}
export class BtcDeriver extends AbstractBitcoreLibDeriver {
  bitcoreLib = BitcoreLib;
}
