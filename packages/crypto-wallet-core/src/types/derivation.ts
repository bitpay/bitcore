export interface Key {
  address: string;
  privKey?: string;
  pubKey?: string;
  // BTC/XRP/ETH-family derivations include the HD path they derived from; SOL's
  // deriver does not set it, so it stays optional rather than lying for every chain.
  path?: string;
}

export interface IDeriver {
  /**
   * Derive an address from the given extended public key(s) and address index.
   * @param {string} network Network name or identifier (e.g., 'mainnet', 'testnet')
   * @param {string | string[]} xpubKey Extended public key(s) (pass an array of keys for multisig)
   * @param {number} addressIndex Index of the address to derive
   * @param {boolean} isChange Whether the address is a change address
   * @param {string} [addressType] Address type (e.g., 'p2pkh', 'p2sh', 'p2wpkh')
   * @param {number} [minSigners] Minimum number of signers for multisig addresses
   */
  deriveAddress(network: string, xpubKey: string | string[], addressIndex: number, isChange: boolean, addressType?: string, minSigners?: number): string;

  /**
   * 
   * @param {string} network Network name or identifier (e.g., 'mainnet', 'testnet')
   * @param {string} xprivKey Extended private key
   * @param {number} addressIndex Index of the address to derive
   * @param {boolean} isChange Whether the address is a change address
   * @param {string} [addressType] Address type (e.g., 'p2pkh', 'p2sh', 'p2wpkh')
   */
  derivePrivateKey(network: string, xprivKey: string, addressIndex: number, isChange: boolean, addressType?: string): Key;

  /**
   * Derive an address from the given extended public key(s) and derivation path.
   * @param {string} network Network name or identifier (e.g., 'mainnet', 'testnet')
   * @param {string | string[]} xpubKey Extended public key(s) (pass an array of keys for multisig)
   * @param {string} path Derivation path (e.g., "m/44'/0'/0'/0/0")
   * @param {string} addressType Address type (e.g., 'p2pkh', 'p2sh', 'p2wpkh')
   * @param {number} [minSigners] Minimum number of signers for multisig addresses
   */
  deriveAddressWithPath(network: string, xpubKey: string | string[], path: string, addressType: string, minSigners?: number): string;

  /**
   * Derive a private key from the given extended private key and derivation path.
   * @param {string} network Network name or identifier (e.g., 'mainnet', 'testnet')
   * @param {string} xprivKey Extended private key
   * @param {string} path Derivation path (e.g., "m/44'/0'/0'/0/0")
   * @param {string} addressType Address type (e.g., 'p2pkh', 'p2sh', 'p2wpkh')
   */
  derivePrivateKeyWithPath(network: string, xprivKey: string, path: string, addressType: string): Key;

  /**
   * Get the address for the given public key(s) and address type.
   * @param {string} network Network name or identifier (e.g., 'mainnet', 'testnet')
   * @param {string | string[]} pubKey Public key(s) or other representation
   * @param {string} addressType Address type (e.g., 'p2pkh', 'p2sh', 'p2wpkh')
   * @param {number} [minSigners] Minimum number of signers for multisig addresses
   */
  getAddress(network: string, pubKey: string | string[], addressType: string, minSigners?: number): string;

  /**
   * Derive the public key for a given chain-native private key representation.
   * Used when importing plaintext private keys that may not include `pubKey`.
   * Caller should clean up buffer after use
   */
  getPublicKey(network: string, privKey: Buffer): string;

  /**
   * Used to normalize output of Key.privKey
   */
  privateKeyToBuffer(privKey: any): Buffer;

  /**
   * Temporary - converts decrypted private key buffer to lib-specific private key format
   */
  bufferToPrivateKey_TEMP(buf: Buffer, network: string): string;
}