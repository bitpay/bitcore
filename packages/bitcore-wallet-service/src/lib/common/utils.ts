import {
  BitcoreLib,
  BitcoreLibCash,
  BitcoreLibDoge,
  BitcoreLibLtc,
  Constants as CWConstants,
  Transactions
} from '@bitpay-labs/crypto-wallet-core';
import _ from 'lodash';
import { singleton } from 'preconditions';
import secp256k1 from 'secp256k1';
import Config from '../../config';
import { logger } from '../logger';
import { Constants } from './constants';
import { Defaults } from './defaults';
import type { IChain } from '../../types/chain';
import type { TxProposal } from '../model/txproposal';

const $ = singleton();
const Bitcore_ = {
  btc: BitcoreLib,
  bch: BitcoreLibCash,
  doge: BitcoreLibDoge,
  ltc: BitcoreLibLtc
};

export const Utils = {

  /**
   * txp.prePublishRaw as a list of raw transactions, or null when it isn't one. An empty list is truthy and
   * hashes to nothing, so without this the value reaches the tx provider and fails as a thrown error rather
   * than a refused check. Mirrors the client-side Verifier helper so both ends agree on a usable fallback.
   *
   * @param txp - the transaction proposal
   */
  prePublishRawParts(txp: TxProposal<any>): string[] | null {
    if (!txp?.prePublishRaw) {
      return null;
    }
    const parts = Array.isArray(txp.prePublishRaw) ? txp.prePublishRaw : [txp.prePublishRaw];
    if (!parts.length || parts.some(raw => !raw || typeof raw !== 'string')) {
      return null;
    }
    return parts;
  },

  /**
   * Shared implementation of IChain.isPrePublishRawBound for account-based chains (SVM/EVM/XRP). True only if
   * txp.prePublishRaw is the same transaction as the current proposal, differing solely in the field BWS
   * mutates at publish (blockhash on SVM, nonce on EVM/XRP). Recovers that field from prePublishRaw, rebuilds
   * the proposal via the chain's own getBitcoreTx, and requires byte-for-byte equality, so a tampered stored
   * proposal cannot reuse an old, still-valid proposalSignature. Fails closed on any error.
   *
   * @param chain - the IChain implementation (provides chain + getBitcoreTx)
   * @param txp - the transaction proposal (must carry prePublishRaw)
   */
  isPrePublishRawBound(chain: IChain, txp: TxProposal<any>): boolean {
    try {
      const prePublishRaw = Utils.prePublishRawParts(txp);
      if (!prePublishRaw) return false;
      const provider = Transactions.get({ chain: txp.chain }) as any;
      if (typeof provider?.getMutableFields !== 'function') return false;
      const mutableFields = provider.getMutableFields(prePublishRaw[0]);
      if (!mutableFields || Object.values(mutableFields).every(v => v == null)) return false;
      const cloned = Object.assign(Object.create(Object.getPrototypeOf(txp)), txp, mutableFields);
      // signed: false to match prePublishRaw, which is captured before any copayer signature exists.
      const rebuilt = chain.getBitcoreTx(cloned, { signed: false }).uncheckedSerialize();
      const rebuiltArr = Array.isArray(rebuilt) ? rebuilt : [rebuilt];
      if (rebuiltArr.length !== prePublishRaw.length) return false;
      return rebuiltArr.every((raw, i) => raw === prePublishRaw[i]);
    } catch (err) {
      logger.warn('prePublishRaw binding check failed for txp %s on %s: %o', txp?.id, txp?.chain, err.stack || err.message || err);
      return false;
    }
  },

  /**
   * @deprecated
   * Moved from ChainService to prevent circular dependency
   */
  getChain(coin: string): string {
    try {
      if (coin === undefined) { // This happens frequently for very old btc wallets/addresses
        return Defaults.CHAIN;
      }
      // TODO add a warning that we are not including chain
      let normalizedChain = coin.toLowerCase();
      if (
        Constants.BITPAY_SUPPORTED_ETH_ERC20[normalizedChain.toUpperCase()] ||
        !Constants.CHAINS[normalizedChain.toUpperCase()]
      ) {
        // default to eth if it's an ETH ERC20 or if we don't know the chain
        normalizedChain = 'eth';
      }
      return normalizedChain;
    } catch (err) {
      logger.error(`Error getting chain for coin ${coin}: %o`, err.stack || err.message || err);
      return Defaults.CHAIN; // coin should always exist but most unit test don't have it -> return btc as default
    }
  },

  /**
   * obj[key], but only if obj has key as an own property. Use it to look up a key that comes from outside
   * (a request, an API response) so that names like "__proto__" or "constructor" can't resolve to inherited members.
   */
  getOwn(obj: any, key: PropertyKey): any {
    return obj != null && Object.hasOwn(obj, key) ? obj[key] : undefined;
  },

  /**
   * True for a non-null, non-array object. Always returns a boolean, never the falsy input itself.
   */
  isObject(obj: unknown): obj is Record<string, any> {
    return typeof obj === 'object' && obj !== null && !Array.isArray(obj);
  },

  /**
   * True for plain objects, including those created with a null prototype.
   */
  isPlainObject(obj: unknown): obj is Record<string, any> {
    if (!Utils.isObject(obj)) return false;
    const prototype = Object.getPrototypeOf(obj);
    return prototype === Object.prototype || prototype === null;
  },

  /**
   * Checks if val is numeric within the confines of Number
   * e.g. '1', 1, '1.1', -1, '-1', 0, '0' are all valid numbers. Null is not. BigInts are not.
   * @param val
   * @returns {boolean}
   */
  isNumber(val) {
    return val != null && !isNaN(val);
  },

  /**
   * True for a numeric, non-negative safe integer, excluding negative zero and numeric strings.
   * Does not enforce JavaScript's array-index limit or an application-specific upper bound.
   */
  isCanonicalIndex(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
  },

  /**
   * True for a non-negative safe integer given as a number or a string of decimal digits.
   * Stricter than isNumber(): rejects fractions, '', ' 1', '0x10', '1e3' and BigInts.
   */
  isUnsignedIntegerish(value: unknown): value is number | string {
    if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return false;
    return Number.isSafeInteger(Number(value)) && Number(value) >= 0;
  },

  /**
   * Same as isNumber(), but also allows BigInts
   * @param val 
   * @returns {boolean}
   */
  isNumberish(val) {
    return Utils.isNumber(val) || typeof val === 'bigint';
  },

  getMissingFields(obj: object, args?: string | Array<string>): Array<string> {
    args = args || [];
    if (!Array.isArray(args)) args = [args];
    if (!Utils.isObject(obj)) return args;
    const missing = args.filter(arg => !Object.hasOwn(obj, arg));
    return missing;
  },

  /**
   *
   * @desc rounds a Javascript number
   * @param {number} number
   * @return {number}
   */
  strip(number: number): number {
    return parseFloat(number.toPrecision(12));
  },

  /* TODO: It would be nice to be compatible with bitcoind signmessage. How
   * the hash is calculated there? */
  hashMessage(text, noReverse) {
    $.checkArgument(text);
    const buf = Buffer.from(text);
    let ret = BitcoreLib.crypto.Hash.sha256sha256(buf);
    if (!noReverse) {
      ret = new BitcoreLib.encoding.BufferReader(ret).readReverse();
    }
    return ret;
  },

  /**
   * True for a hex-encoded compressed or uncompressed secp256k1 public key that is a point on the curve.
   * BitcoreLib.PublicKey.isValid alone accepts strings of the wrong length, so the format is checked first.
   */
  isValidSecp256k1PublicKey(value: unknown): value is string {
    return typeof value === 'string' && /^(0[23][0-9a-f]{64}|04[0-9a-f]{128})$/i.test(value) && BitcoreLib.PublicKey.isValid(value);
  },

  verifyMessage(message, signature, publicKey) {
    $.checkArgument(message);

    const flattenedMessage = Array.isArray(message) ? message.join(',') : message;
    const hash = Utils.hashMessage(flattenedMessage, true);

    const sig = Utils._tryImportSignature(signature);
    if (!sig) {
      return false;
    }

    const publicKeyBuffer = Utils._tryImportPublicKey(publicKey);
    if (!publicKeyBuffer) {
      return false;
    }

    return Utils._tryVerifyMessage(hash, sig, publicKeyBuffer);
  },

  _tryImportPublicKey(publicKey) {
    let publicKeyBuffer = publicKey;
    try {
      if (!Buffer.isBuffer(publicKey)) {
        publicKeyBuffer = Buffer.from(publicKey, 'hex');
      }
      return publicKeyBuffer;
    } catch (e) {
      logger.error('_tryImportPublicKey encountered an error: %o', e);
      return false;
    }
  },

  _tryImportSignature(signature) {
    try {
      let signatureBuffer = signature;
      if (!Buffer.isBuffer(signature)) {
        signatureBuffer = Buffer.from(signature, 'hex');
      }
      // uses the native module (c++) for performance vs bitcore lib (javascript)
      return secp256k1.signatureImport(signatureBuffer);
    } catch (e) {
      logger.error('_tryImportSignature encountered an error: %o', e);
      return false;
    }
  },

  _tryVerifyMessage(hash, sig, publicKeyBuffer) {
    try {
      // uses the native module (c++) for performance vs bitcore lib (javascript)
      return secp256k1.ecdsaVerify(sig, hash, publicKeyBuffer);
    } catch (e) {
      logger.error('_tryVerifyMessage encountered an error: %o', e);
      return false;
    }
  },

  formatAmount(satoshis, unit, opts) {
    const UNITS = Object.entries(CWConstants.UNITS).reduce((units, [currency, currencyConfig]) => {
      units[currency] = {
        toSatoshis: currencyConfig.toSatoshis,
        maxDecimals: currencyConfig.short.maxDecimals,
        minDecimals: currencyConfig.short.minDecimals
      };
      return units;
    }, {} as { [currency: string]: { toSatoshis: number; maxDecimals: number; minDecimals: number } });

    $.shouldBeNumber(satoshis);

    function addSeparators(nStr, thousands, decimal, minDecimals) {
      nStr = nStr.replace('.', decimal);
      const x = nStr.split(decimal);
      let x0 = x[0];
      let x1 = x[1];

      x1 = _.dropRightWhile(x1, (n, i) => {
        return n == '0' && i >= minDecimals;
      }).join('');
      const x2 = x.length > 1 ? decimal + x1 : '';

      x0 = x0.replace(/\B(?=(\d{3})+(?!\d))/g, thousands);
      return x0 + x2;
    }

    opts = opts || {};

    if (!UNITS[unit] && !opts.decimals && !opts.toSatoshis) {
      return Number(satoshis).toLocaleString();
    }

    const u = Object.assign({}, UNITS[unit], opts);
    const decimals = opts.decimals ? opts.decimals : u;
    const toSatoshis = opts.toSatoshis ? opts.toSatoshis : u.toSatoshis;

    const amount = (satoshis / toSatoshis).toFixed(decimals.maxDecimals);
    return addSeparators(amount, opts.thousandsSeparator || ',', opts.decimalSeparator || '.', decimals.minDecimals);
  },

  formatAmountInBtc(amount) {
    return (
      Utils.formatAmount(amount, 'btc', {
        minDecimals: 8,
        maxDecimals: 8
      }) + 'btc'
    );
  },

  formatUtxos(utxos) {
    if (!utxos?.length) return 'none';
    return utxos.map(i => {
      const amount = Utils.formatAmountInBtc(i.satoshis);
      const confirmations = i.confirmations ? i.confirmations + 'c' : 'u';
      return amount + '/' + confirmations;
    }).join(', ');
  },

  formatRatio(ratio) {
    return (ratio * 100).toFixed(4) + '%';
  },

  formatSize(size) {
    return (size / 1000).toFixed(4) + 'kB';
  },

  parseVersion(version) {
    const v: {
      agent?: string;
      major?: number | null;
      minor?: number | null;
      patch?: number | null;
    } = {};

    if (!version) return null;

    let x = version.split('-');
    if (x.length != 2) {
      v.agent = version;
      return v;
    }
    v.agent = ['bwc', 'bws'].includes(x[0]) ? 'bwc' : x[0];
    x = x[1].split('.');
    v.major = x[0] ? parseInt(x[0]) : null;
    v.minor = x[1] ? parseInt(x[1]) : null;
    v.patch = x[2] ? parseInt(x[2]) : null;

    return v;
  },

  parseAppVersion(agent) {
    const v: {
      app?: string;
      major?: number | null;
      minor?: number | null;
      patch?: number | null;
    } = {};
    if (!agent) return null;
    agent = agent.toLowerCase();

    let w;
    w = agent.indexOf('copay');
    if (w >= 0) {
      v.app = 'copay';
    } else {
      w = agent.indexOf('bitpay');
      if (w >= 0) {
        v.app = 'bitpay';
      } else {
        v.app = 'other';
        return v;
      }
    }

    const version = agent.substr(w + v.app.length);
    const x = version.split('.');
    v.major = x[0] ? parseInt(x[0].replace(/\D/g, '')) : null;
    v.minor = x[1] ? parseInt(x[1]) : null;
    v.patch = x[2] ? parseInt(x[2]) : null;

    return v;
  },

  getIpFromReq(req): string {
    let ip = '';
    if (req.headers) {
      if (req.headers['x-forwarded-for']) {
        ip = req.headers['x-forwarded-for'].split(',')[0];
      } else if (req.headers['x-real-ip']) {
        ip = req.headers['x-real-ip'].split(',')[0];
      }
    }
    if (!ip && req.ip) ip = req.ip;
    if (!ip && req.connection?.remoteAddress) ip = req.connection.remoteAddress;

    if (ip && typeof ip === 'string') ip = ip.trim();

    return ip;
  },

  checkValueInCollection(value, collection) {
    if (typeof value !== 'string') return false;
    return Object.values(collection).includes(value);
  },

  getAddressCoin(address) {
    try {
      new Bitcore_['btc'].Address(address);
      return 'btc';
    } catch {
      try {
        new Bitcore_['bch'].Address(address);
        return 'bch';
      } catch {
        try {
          new Bitcore_['doge'].Address(address);
          return 'doge';
        } catch {
          try {
            new Bitcore_['ltc'].Address(address);
            return 'ltc';
          } catch {
            return;
          }
        }
      }
    }
  },

  translateAddress(address, coin) {
    const origCoin = Utils.getAddressCoin(address);
    const origAddress = new Bitcore_[origCoin!].Address(address);
    const origObj = origAddress.toObject();

    const result = Bitcore_[coin].Address.fromObject(origObj);
    return coin == 'bch' ? result.toLegacyAddress() : result.toString();
  },

  compareNetworks(network1, network2, chain) {
    network1 = network1 ? Utils.getNetworkName(chain, network1.toLowerCase()) : null;
    network2 = network2 ? Utils.getNetworkName(chain, network2.toLowerCase()) : null;

    if (network1 == network2) return true;
    if (Config.allowRegtest && ['testnet', 'regtest'].includes(Utils.getNetworkType(network1)) && ['testnet', 'regtest'].includes(Utils.getNetworkType(network2))) return true;
    return false;
  },

  // Good for going from generic 'testnet' to specific 'testnet3', 'sepolia', etc
  getNetworkName(chain, network) {
    const alias = Utils.getOwn(Utils.getOwn(Constants.NETWORK_ALIASES, chain), network);
    return alias || network;
  },

  // Good for going from specific 'testnet3', 'sepolia', etc to generic 'testnet'
  getGenericName(network) {
    if (network === 'mainnet') return 'livenet';
    const isTestnet = !!Object.keys(Constants.NETWORK_ALIASES).find(key => Constants.NETWORK_ALIASES[key].testnet === network);
    if (isTestnet) return 'testnet';
    return network;
  },

  getNetworkType(network) {
    if (['mainnet', 'livenet'].includes(network)) {
      return 'mainnet';
    }
    if (network === 'regtest') {
      return 'regtest';
    }
    return 'testnet';
  },

  getAddressNetworkForDbLookup(address, network) {
    const generic = Utils.getGenericName(network);
    if (generic === 'livenet') return address;
    return `${address}:${generic}`;
  },

  castToBool(input: any) {
    input = input?.toString();
    if (input?.toLowerCase() === 'true' || input == '1') {
      return true;
    }
    return false;
  },

  /**
   * Sort array by keys in ascending order
   * @param {Array<T>} arr Array to be sorted
   * @param {...(string|string[])} keys Keys to sort by in order. If a key is an array, it will be treated as a nested key.
   *  e.g.: sortAsc(arr, 'a', 'b', ['c', 'd']) will sort by a, then b, then c.d
   * @returns 
   */
  sortAsc<T = any>(arr: Array<T>, ...keys: (string | string[])[]): Array<T> {
    function normalizeVal(v) {
      if (v === undefined) return '\uFFFF'; // highest possible value, sorts last
      if (v === null || v === false || v?.toString() === 'NaN') return 0;
      if (v === true) return 1;
      return v;
    }

    function compareVals(a, b): number {
      a = normalizeVal(a);
      b = normalizeVal(b);

      // Compare bigints directly to avoid loss of precision via Number()
      if (typeof a === 'bigint' && typeof b === 'bigint') {
        return a < b ? -1 : a > b ? 1 : 0;
      }

      // Numeric comparison for numbers, bigints, and non-empty numeric strings
      const aIsNumeric = typeof a !== 'string' ? !isNaN(Number(a)) : a.trim() !== '' && !isNaN(Number(a));
      const bIsNumeric = typeof b !== 'string' ? !isNaN(Number(b)) : b.trim() !== '' && !isNaN(Number(b));
      if (aIsNumeric && bIsNumeric) {
        const na = Number(a);
        const nb = Number(b);
        return na < nb ? -1 : na > nb ? 1 : 0;
      }

      // String comparison fallback
      const sa = String(a);
      const sb = String(b);
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    }

    if (!keys.length) {
      return arr.sort((a, b) => compareVals(a, b));
    }

    return arr.sort((a, b) => {
      for (const k of keys) {
        const cmp = compareVals(
          Array.isArray(k) ? k.reduce((val, key) => val[key], a) : a[k],
          Array.isArray(k) ? k.reduce((val, key) => val[key], b) : b[k]
        );
        if (cmp !== 0) return cmp;
      }
      return 0;
    });
  },

  /**
   * Sort array by keys in descending order
   * @param {Array<T>} arr Array to be sorted
   * @param {...(string|string[])} keys Keys to sort by in order. If a key is an array, it will be treated as a nested key.
   *  e.g.: sortDesc(arr, 'a', 'b', ['c', 'd']) will sort by a, then b, then c.d
   */
  sortDesc<T = any>(arr: Array<T>, ...keys: (string | string[])[]): Array<T> {
    return Utils.sortAsc(arr, ...keys).reverse();
  },

  /**
   * Return a new object with only the specified keys
   * E.g.: pick({a: 1, b: 2, c: 3, d: 4}, 'a', 'c') => {a: 1, c: 3}
   * 
   * Keys can be given as an array
   * E.g.: pick({a: 1, b: 2, c: 3, d: 4}, ['a', 'c']) => {a: 1, c: 3}
   * 
   * Keys are flattened
   * E.g.: pick({a: 1, b: 2, c: 3, d: 4}, ['a', ['c']], 'd') => {a: 1, c: 3, d: 4}
   * 
   * Properties that are defined but nullish will be included on result
   * E.g.: pick({a: 1, b: 2, c: null, d: undefined}, ['a', 'c', 'd']) => {a: 1, c: null, d: undefined}
   *
   * Non-existent properties will not exist on result
   * E.g.: pick({a: 1, b: 2, c: null, d: 4}, ['a', 'e']) => {a: 1}
   * @param {Object} obj Object to pick keys from
   * @param keys Keys to pick from obj
   * @returns {Object} New object with only the specified keys
   */
  pick<T>(obj: T, ...keys): Partial<T> {
    keys = keys.flat();
    const retval: Partial<T> = {};
    if (!obj) return retval;
    for (const key of keys) {
      if (Object.hasOwn(obj as object, key)) {
        retval[key] = obj[key];
      }
    }
    return retval;
  },

  /**
   * Takes an array of array-pairs and converts them to key-value map
   * @param {Array<Array<any, any>>} input e.g. [[a, 1], [b, 2]]
   * @returns {Object} e.g. { a: 1, b: 2 }
   */
  fromPairs(input: Array<[any, any]>) {
    return input.reduce((map, [k, v]) => {
      map[k] = v;
      return map;
    }, {});
  },

  /**
   * Returns the elements of arr1 that are NOT in arr2
   * @param {Array<any>} arr1 Elements to filter
   * @param {Array<any>} [arr2] Elements to remove from arr1 if they exist. If not provided, returns a copy of arr1.
   * @returns 
   */
  difference(arr1: any, arr2: any) {
    if (!Array.isArray(arr1)) return [];
    if (!Array.isArray(arr2)) arr2 = null;
    return arr1.filter(x => !arr2?.includes(x));
  },

  /**
   * Shuffles array using a Fisher-Yates shuffle
   * @param {Array<any>} array Array to shuffle
   * @returns New array of shuffled elements
   */
  shuffle(array: Array<any>) {
    const retval = [...array];
    for (let i = retval.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [retval[i], retval[j]] = [retval[j], retval[i]];
    }
    return retval;
  },

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  },

  /**
   * A MongoDB connection string that is safe to log: the user name and password are replaced by
   * '***', and the query string is left out because its options can hold credentials too
   * (e.g. tlsCertificateKeyFilePassword, authMechanismProperties).
   */
  redactMongoUri(uri: unknown): string {
    return String(uri ?? '')
      // up to the last '@', so a password with an unencoded '@' is still covered
      .replace(/^([a-z][a-z0-9+.-]*:\/\/).*@/i, '$1***@')
      .split('?')[0];
  },

  convertXPubKeyForNetwork(xPubKey: string, chain: string, network: string) {
    // Convert named network for non-UTXO chains to generic name (e.g. sepolia -> testnet)
    network = !Bitcore_[chain] ? Utils.getGenericName(network) : network;
    const lib = Bitcore_[chain] || BitcoreLib;
    $.checkArgument(xPubKey, 'xPubKey is required at <convertXPubKeyForNetwork()>');
    $.checkArgument(chain, 'chain is required at <convertXPubKeyForNetwork()>');
    $.checkArgument(lib.Networks.get(network), 'invalid network at <convertXPubKeyForNetwork()>: ' + network);
    const hdPubKeyObj = new lib.HDPublicKey(xPubKey).toObject();
    hdPubKeyObj.network = network;
    delete hdPubKeyObj.checksum;
    delete hdPubKeyObj.xpubkey;
    const newHdPubKey = lib.HDPublicKey.fromObject(hdPubKeyObj);
    return newHdPubKey.toString();
  },

  /**
   * Generates a range of numbers from [a to b) with the given step. Supports reverse ranges.
   * @param a Start of the range (inclusive)
   * @param b End of the range (exclusive)
   * @param step Step size for the range (default: 1)
   * @returns Array of numbers from a to b with the given step
   * @example
   * Utils.range(1, 5); // => [1, 2, 3, 4]
   * Utils.range(1, 10, 2); // => [1, 3, 5, 7, 9]
   * Utils.range(5, 1); // => [5, 4, 3, 2]
   */
  range(a: number, b: number, step: number = 1) {
    $.checkArgument(step > 0, 'step must be a positive number at <range()>');
    const reverse = a > b;
    return Array.from({ length: Math.ceil(Math.abs(b - a) / step) }, (_, i) => reverse ? (a - i * step) : (a + i * step));
  }
};
