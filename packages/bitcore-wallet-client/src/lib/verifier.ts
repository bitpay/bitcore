import {
  BitcoreLib as Bitcore,
  BitcoreLibCash,
  BitcoreLibDoge,
  BitcoreLibLtc,
  Utils as CWCUtils,
  Validation as CWCValidation,
  Transactions,
  Web3
} from '@bitpay-labs/crypto-wallet-core';
import { singleton } from 'preconditions';
import { Constants, Utils } from './common';
import { Credentials } from './credentials';
import log from './log';
import type { Address } from '../types/address';

const $ = singleton();

// Each supported multisig/UTXO chain canonicalizes destinations through its
// own bitcore-lib fork's Address class rather than raw string/lowercase
// comparison, so equivalent encodings (BTC/LTC Bech32 case, LTC legacy
// `3...`/modern `M...` P2SH, BCH cashaddr/legacy) compare equal while
// unparseable addresses throw and are treated as a verification failure
// instead of matching merely because their raw strings match.
const ADDRESS_LIB_BY_CHAIN: Record<string, { Address: new (address: string) => { toString(): string } }> = {
  btc: Bitcore,
  bch: BitcoreLibCash,
  doge: BitcoreLibDoge,
  ltc: BitcoreLibLtc
};

interface PayproEntry {
  toAddress: string;
  amount: bigint;
  /** The original output/instruction object, for chain-family fields beyond address+amount (EVM calldata, etc). */
  raw: any;
}

type PayproEntriesNormalizationResult =
  | { valid: true; entries: PayproEntry[] }
  | {
    valid: false;
    invalidEntryIndex: number;
    invalidField: 'destination address' | 'amount';
  };

/**
 * @desc Verifier constructor. Checks data given by the server
 *
 * @constructor
 */
export class Verifier {
  private static _useRegtest: boolean = false;

  private static normalizeAtomicValue(value) {
    if (typeof value === 'bigint') return value >= 0n ? value : null;
    if (typeof value === 'number') {
      // Preserve the integer value actually represented by JavaScript, including unsafe Numbers.
      return Number.isInteger(value) && value >= 0 ? BigInt(value) : null;
    }
    if (
      typeof value === 'string' &&
      (/^(0|[1-9]\d*)$/.test(value) || /^0x[0-9a-fA-F]+$/.test(value))
    ) {
      return BigInt(value);
    }
    return null;
  }

  private static atomicValuesEqual(value1, value2) {
    const normalizedValue1 = this.normalizeAtomicValue(value1);
    const normalizedValue2 = this.normalizeAtomicValue(value2);
    return normalizedValue1 !== null &&
      normalizedValue2 !== null &&
      normalizedValue1 === normalizedValue2;
  }

  private static optionalAtomicValuesEqual(value1, value2) {
    const value1Missing = value1 == null;
    const value2Missing = value2 == null;
    if (value1Missing || value2Missing) return value1Missing && value2Missing;
    return this.atomicValuesEqual(value1, value2);
  }

  private static optionalStringsEqual(value1: any, value2: any): boolean {
    const value1Missing = value1 == null;
    const value2Missing = value2 == null;
    if (value1Missing || value2Missing) return value1Missing && value2Missing;
    return typeof value1 === 'string' && typeof value2 === 'string' && value1 === value2;
  }

  private static mapInputsByOutpoint(inputs) {
    if (!Array.isArray(inputs)) return null;

    const inputsByOutpoint = new Map<string, bigint>();
    let total = 0n;
    for (const input of inputs) {
      const vout = this.normalizeAtomicValue(input?.vout);
      const satoshis = this.normalizeAtomicValue(input?.satoshis);
      if (typeof input?.txid !== 'string' || !input.txid || vout === null || satoshis === null) {
        return null;
      }

      const outpoint = `${input.txid}:${vout}`;
      if (inputsByOutpoint.has(outpoint)) return null;

      inputsByOutpoint.set(outpoint, satoshis);
      total += satoshis;
    }

    return { inputsByOutpoint, total };
  }

  private static explicitInputsEqual(inputs1, inputs2) {
    const mappedInputs1 = this.mapInputsByOutpoint(inputs1);
    const mappedInputs2 = this.mapInputsByOutpoint(inputs2);
    if (!mappedInputs1 || !mappedInputs2) return false;
    if (mappedInputs1.inputsByOutpoint.size !== mappedInputs2.inputsByOutpoint.size) return false;
    if (mappedInputs1.total !== mappedInputs2.total) return false;

    for (const [outpoint, satoshis] of mappedInputs1.inputsByOutpoint) {
      if (mappedInputs2.inputsByOutpoint.get(outpoint) !== satoshis) return false;
    }
    return true;
  }

  static useRegtest() {
    this._useRegtest = true;
  }

  static useTestnet() {
    this._useRegtest = false;
  }
  
  /**
   * Check address by deriving it from credentials and comparing
   */
  static checkAddress(
    credentials: Credentials,
    address: Address,
    /** Escrow inputs (BCH only) */
    escrowInputs?: Array<any>
  ) {
    $.checkState(credentials.isComplete(), 'Failed state: credentials at <checkAddress>');

    let network = credentials.network;
    if (network === 'testnet' && this._useRegtest) {
      network = 'regtest';
    }

    const local = Utils.deriveAddress(
      address.type || credentials.addressType,
      credentials.publicKeyRing,
      address.path,
      credentials.m,
      network,
      credentials.chain,
      escrowInputs,
      credentials.hardwareSourcePublicKey,
      credentials.clientDerivedPublicKey
    );
    return (
      local.address == address.address &&
      Array.isArray(address.publicKeys) && // type narrowing
      CWCUtils.difference(local.publicKeys, address.publicKeys).length === 0
    );
  }

  /**
   * Check copayers
   *
   * @param {Credentials} credentials
   * @param {Array} copayers
   * @returns {Boolean} true or false
   */
  static checkCopayers(credentials: Credentials, copayers, opts?: { isTss?: boolean }) {
    opts = opts || {};
    $.checkState(credentials.walletPrivKey, 'Failed state: credentials at <checkCopayers>');
    const walletPubKey = Bitcore.PrivateKey.fromString(credentials.walletPrivKey)
      .toPublicKey()
      .toString();

    if (copayers.length != credentials.n && !opts.isTss) {
      log.error('Missing public keys in server response');
      return false;
    }

    // Repeated xpub kes?
    const uniq = [];
    let error;
    for (const copayer of copayers || []) {
      if (uniq[copayer.xPubKey]++) {
        log.error('Repeated public keys in server response');
        error = true;
      }

      // Not signed pub keys
      if (
        !(copayer.encryptedName || copayer.name) ||
        !copayer.xPubKey ||
        !copayer.requestPubKey ||
        !copayer.signature
      ) {
        log.error('Missing copayer fields in server response');
        error = true;
      } else {
        const hash = Utils.getCopayerHash(
          copayer.encryptedName || copayer.name,
          copayer.xPubKey,
          copayer.requestPubKey
        );
        if (!Utils.verifyMessage(hash, copayer.signature, walletPubKey)) {
          log.error('Invalid signatures in server response');
          error = true;
        }
      }
      if (error) break;
    }

    if (error) return false;

    if (!copayers.map(c => c.xPubKey).includes(credentials.xPubKey)) {
      log.error('Server response does not contains our public keys');
      return false;
    }
    return true;
  }

  static checkProposalCreation(args, txp, encryptingKey) {
    const strEqual = (str1, str2) => {
      return (!str1 && !str2) || str1 === str2;
    };

    if (txp.outputs.length != args.outputs.length) return false;

    for (let i = 0; i < txp.outputs.length; i++) {
      const o1 = txp.outputs[i];
      const o2 = args.outputs[i];
      if (!strEqual(o1.toAddress, o2.toAddress)) return false;
      if (!strEqual(o1.script, o2.script)) return false;
      if (!this.optionalAtomicValuesEqual(o1.tag, o2.tag)) return false;
      if (!this.createAtaEqual(o1.createAta, o2.createAta)) return false;
      // Amounts need to be equal OR sendMax arg is set and amount arg is omitted, otherwise return check failure
      if (o1.amount != o2.amount && !(args.sendMax && o2.amount == null)) return false;
      let decryptedMessage: boolean | string = false;
      try {
        decryptedMessage = Utils.decryptMessage(o2.message, encryptingKey);
      } catch {/** no op - use default (false) */}
      if (!strEqual(o1.message, decryptedMessage)) return false;
    }

    let changeAddress;
    if (txp.changeAddress) {
      changeAddress = txp.changeAddress.address;
    }
    if (args.changeAddress && !strEqual(changeAddress, args.changeAddress))
      return false;
    if (typeof args.feePerKb === 'number' && txp.feePerKb != args.feePerKb)
      return false;
    if (args.fee != null && !this.atomicValuesEqual(args.fee, txp.fee))
      return false;
    for (const field of ['gasPrice', 'maxGasFee', 'priorityGasFee']) {
      if (args[field] != null && !this.atomicValuesEqual(args[field], txp[field]))
        return false;
    }
    // XRP uses named transaction types; EVM uses numeric types.
    if (args.txType != null && args.txType !== txp.txType && !this.atomicValuesEqual(args.txType, txp.txType))
      return false;
    if (args.gasPrice != null && (Number(txp.txType ?? 0) !== 0 || txp.maxGasFee != null))
      return false;
    if (args.inputs != null && !this.explicitInputsEqual(args.inputs, txp.inputs))
      return false;
    if (!this.optionalAtomicValuesEqual(args.destinationTag, txp.destinationTag))
      return false;
    if (!strEqual(txp.payProUrl, args.payProUrl)) return false;

    let decryptedMessage: boolean | string = false;
    try {
      decryptedMessage = Utils.decryptMessage(args.message, encryptingKey);
    } catch {/** no op - use default (false) */}
    if (!strEqual(txp.message, decryptedMessage)) return false;
    if (
      (args.customData || txp.customData) &&
      !CWCUtils.isEqual(txp.customData, args.customData)
    )
      return false;

    return true;
  }

  /**
   * Check transaction proposal
   * 
   * Confirms tx proposal signature, and if paypro included in ops, confirms it
   *
   * @param {Function} credentials
   * @param {Object} txp
   * @param {Object} Optional: paypro
   * @param {Boolean} isLegit
   */
  static checkTxProposal(credentials, txp, opts) {
    opts = opts || {};

    return this.checkTxProposalSignature(credentials, txp) &&
      (!opts.paypro || this.checkPaypro(txp, opts.paypro));
  }

  static checkTxProposalSignature(credentials, txp) {
    $.checkArgument(txp.creatorId, 'Invalid txp: Missing creatorId');
    $.checkState(credentials.isComplete(), 'Failed state: credentials at checkTxProposalSignature');

    const chain = txp.chain?.toLowerCase() || Utils.getChain(txp.coin); // getChain -> backwards compatibility
    const creatorKeys = (credentials.publicKeyRing || []).find(item => Utils.xPubToCopayerId(chain, item.xPubKey) === txp.creatorId);
    if (!creatorKeys) {
      log.debug(`[TXP ${txp.id}] Creator keys not found in public key ring`);
      return false;
    }
    let creatorSigningPubKey;

    // If the txp using a selfsigned pub key?
    if (txp.proposalSignaturePubKey) {
      // Verify it...
      if (!Utils.verifyRequestPubKey(txp.proposalSignaturePubKey, txp.proposalSignaturePubKeySig, creatorKeys.xPubKey)) {
        log.debug(`[TXP ${txp.id}] Invalid proposalSignaturePubKeySig`);
        return false;
      }

      creatorSigningPubKey = txp.proposalSignaturePubKey;
    } else {
      creatorSigningPubKey = creatorKeys.requestPubKey;
    }
    if (!creatorSigningPubKey) {
      log.debug(`[TXP ${txp.id}] Creator signing public key not found`);
      return false;
    }

    let hash;
    if (parseInt(txp.version) >= 3) {
      const t = Utils.buildTx(txp);
      hash = t.uncheckedSerialize();
    } else {
      throw new Error('Transaction proposal not supported');
    }

    log.debug(`[TXP ${txp.id}] Regenerating & verifying tx proposal hash -> Hash: ${hash}, Signature: ${txp.proposalSignature}`);
  
    // The signature is only trusted if it matches the tx we rebuilt, or (on publish-mutable chains) the
    // pre-publish serialization that we can tie back to this proposal. Anything else stays untrusted.
    let signatureTrusted = Utils.verifyMessage(hash, txp.proposalSignature, creatorSigningPubKey);
    if (!signatureTrusted) {
      // Local rebuild != creator's signature. Legit only when BWS mutated a field at publish (SVM recent
      // blockhash, or EVM/XRP deferred nonce): the creator signed the pre-publish serialization, stored as
      // txp.prePublishRaw. Trust it only if the signature is valid over it AND it is bound to this proposal.
      const prePublishRaw = this.prePublishRawParts(txp);
      if (!prePublishRaw) {
        log.debug(`[TXP ${txp.id}] Invalid proposal signature, no usable prePublishRaw to fall back to`);
      } else if (!Utils.verifyMessage(prePublishRaw, txp.proposalSignature, creatorSigningPubKey)) {
        log.debug(`[TXP ${txp.id}] Invalid proposal signature, even with prePublishRaw fallback`);
      } else if (!this.checkPrePublishRaw(chain, txp)) {
        log.warn(`[TXP ${txp.id}] prePublishRaw is not bound to this proposal; possible server tampering`);
      } else {
        signatureTrusted = true;
      }
    }
    if (!signatureTrusted) {
      return false;
    }

    // The signature is trusted at this point. Still need the proposal's addresses to be what this wallet
    // expects before accepting it.
    return this.checkProposalAddresses(credentials, chain, txp);
  }

  /**
   * Checks the proposal carries the address fields this wallet expects for its chain. Account-based chains
   * have no change or escrow address, so they must carry neither. UTXO chains need a change address that is
   * ours (or sendMax), an escrow address on the wallets that can escrow, and any address present must be
   * ours. A chain we don't recognize gets no pass: we can't state its address rules, so we can't verify them.
   *
   * @param {Object} credentials
   * @param {string} chain - lower-cased chain of the proposal
   * @param {Object} txp - the transaction proposal
   */
  static checkProposalAddresses(credentials, chain, txp) {
    const isAccountChain = [
      ...Constants.EVM_CHAINS,
      ...Constants.SVM_CHAINS,
      ...Constants.RIPPLE_CHAINS
    ].includes(chain);
    if (isAccountChain) {
      if (txp.changeAddress || txp.escrowAddress) {
        log.warn(`[TXP ${txp.id}] Unexpected change/escrow address on ${chain} proposal`);
        return false;
      }
      return true;
    }
    if (!Constants.UTXO_CHAINS.includes(chain)) {
      log.warn(`[TXP ${txp.id}] Cannot verify addresses for unrecognized chain ${chain}`);
      return false;
    }
    if (txp.changeAddress) {
      if (!this.checkAddress(credentials, txp.changeAddress)) {
        log.debug(`[TXP ${txp.id}] Invalid change address`);
        return false;
      }
    } else if (!txp.sendMax) {
      log.warn(`[TXP ${txp.id}] Missing change address for non sendMax transaction proposal`);
      return false;
    }
    // BWS copies instantAcceptanceEscrow onto every proposal but only creates an escrow address for a
    // ZCE-capable wallet, so the flag alone does not mean one is owed. Require it exactly where the server
    // would have made one, otherwise a BTC wallet whose client sent the flag fails a proposal that is fine.
    const zceCapable = chain === 'bch' && credentials.addressType === Constants.SCRIPT_TYPES.P2PKH;
    if (zceCapable && txp.instantAcceptanceEscrow && !txp.escrowAddress) {
      log.warn(`[TXP ${txp.id}] Missing escrow address for instant acceptance proposal`);
      return false;
    }
    if (txp.escrowAddress && !this.checkAddress(credentials, txp.escrowAddress, txp.inputs)) {
      log.debug(`[TXP ${txp.id}] Invalid escrow address`);
      return false;
    }
    return true;
  }

  /**
   * txp.prePublishRaw as a list of raw transactions, or null when it isn't one. The server supplies this
   * value, so it arrives in whatever shape the server chose: one raw tx, a list of them, or something
   * unusable like an empty list, which hashes to nothing and makes Utils.verifyMessage throw rather than
   * report a failed check.
   *
   * @param {Object} txp - the transaction proposal
   */
  static prePublishRawParts(txp): string[] | null {
    if (!txp.prePublishRaw) {
      return null;
    }
    const parts = Array.isArray(txp.prePublishRaw) ? txp.prePublishRaw : [txp.prePublishRaw];
    if (!parts.length || parts.some(raw => !raw || typeof raw !== 'string')) {
      return null;
    }
    return parts;
  }

  /**
   * True only if txp.prePublishRaw is the same transaction as the current proposal, differing solely in a
   * field BWS mutates at publish (SVM blockhash / EVM-XRP nonce). Binds the creator's fallback signature to
   * this proposal: without it a compromised server could pair a valid (prePublishRaw, proposalSignature)
   * with a tampered destination/amount. Rejects non-mutable chains and fails closed on any error.
   *
   * @param {string} chain - lower-cased chain of the proposal
   * @param {Object} txp - the transaction proposal (must carry prePublishRaw)
   */
  static checkPrePublishRaw(chain, txp) {
    // Only chains with a publish-mutable serialized field legitimately carry prePublishRaw: the recent
    // blockhash (SVM) or account nonce (EVM/XRP). Anywhere else (e.g. UTXO) its presence is illegitimate.
    const canHaveMutableLifetime = [
      ...Constants.SVM_CHAINS,
      ...Constants.EVM_CHAINS,
      ...Constants.RIPPLE_CHAINS
    ].includes(chain);
    if (!canHaveMutableLifetime) {
      log.warn(`[TXP ${txp.id}] prePublishRaw present on chain ${chain} that cannot mutate at publish; refusing fallback`);
      return false;
    }
    try {
      const prePublishRaw = this.prePublishRawParts(txp);
      if (!prePublishRaw) {
        return false;
      }
      // Recover the mutable field (blockhash / nonce) from the pre-publish serialization the creator signed;
      // the stored proposal carries the refreshed value, so it isn't readable off txp directly.
      const provider: any = Transactions.get({ chain });
      const mutableFields = provider.getMutableFields(prePublishRaw[0]);
      if (!mutableFields || Object.values(mutableFields).every(v => v == null)) {
        log.warn(`[TXP ${txp.id}] Could not recover pre-publish mutable fields from prePublishRaw; refusing fallback`);
        return false;
      }
      // Rebuild with the pre-publish mutable field: an untampered proposal reproduces prePublishRaw exactly;
      // any changed field (destination, amount, from, contract) serializes differently and fails the compare.
      const rebuilt = Utils.buildTx({ ...txp, ...mutableFields }).uncheckedSerialize();
      const rebuiltArr = Array.isArray(rebuilt) ? rebuilt : [rebuilt];
      // Require a non-empty, positive match: two empty sets would make `.every()` vacuously true.
      if (!rebuiltArr.length || rebuiltArr.length !== prePublishRaw.length) {
        return false;
      }
      return rebuiltArr.every((raw, i) => raw === prePublishRaw[i]);
    } catch (err) {
      log.warn(`[TXP ${txp.id}] Failed to verify prePublishRaw binding: ${err?.message || err}`);
      return false;
    }
  }

  /**
   * Checks a PayPro-funded transaction proposal against the signed PayPro
   * response it was supposed to pay. Rejects transaction modes that rewrite
   * the verified outputs during construction.
   * The caller decides whether PayPro applies and supplies its verified response.
   *
   * `txp` is sourced from BWS and is untrusted - a compromised server or a
   * malicious co-signer could have altered it. `payproOpts` is derived from
   * a directly-verified, signed PayPro response and is treated as ground
   * truth. Any mismatch between them is therefore presumed tampering, not a
   * benign difference, and the default outcome on any doubt is rejection.
   *
   * The general rule: compare exactly whatever determines what the merchant
   * receives or how the payment is attributed, for whichever chain family
   * the proposal resolves to, and explicitly exclude fields that only affect
   * fees or transport (EVM gas price/limit, UTXO input selection and
   * change). Destination address and amount alone are not sufficient once a
   * chain's instructions carry payment meaning outside those two fields -
   * most notably, ERC-20 (and other token) instructions typically show a
   * visible `amount` of `0`, with the real recipient and amount encoded in
   * calldata, which would make destination+amount alone a vacuous check.
   */
  static checkPaypro(txp, payproOpts) {
    const falseWithLogWarn = (reason: string): false => {
      const txpId = txp && typeof txp === 'object' && typeof txp.id === 'string'
        ? txp.id
        : 'unknown';
      log.warn(`[TXP ${txpId}] PayPro verification failed: ${reason}`);
      return false;
    };

    // Validate and normalize the complete proposal and invoice before comparing them.
    if (!txp || typeof txp !== 'object') return falseWithLogWarn('missing transaction proposal');
    if (!payproOpts || typeof payproOpts !== 'object') return falseWithLogWarn('missing PayPro data');
    if (!Array.isArray(payproOpts.instructions) || payproOpts.instructions.length === 0) {
      return falseWithLogWarn('missing PayPro instructions');
    }
    // txp.version snapshot validation
    const versionValue = txp.version;
    if (
      typeof versionValue !== 'number' &&
      typeof versionValue !== 'string'
    ) return falseWithLogWarn('invalid transaction proposal version');
    const version = Number(versionValue);
    if (!Number.isInteger(version) || version < 3) {
      return falseWithLogWarn('invalid transaction proposal version');
    }

    let chain: string;
    if (txp.chain == null || txp.chain === '') {
      if (typeof txp.coin !== 'string' || txp.coin === '') {
        return falseWithLogWarn('missing transaction chain');
      }
      const coin = txp.coin.toLowerCase();
      // Cannot fallback to 'eth' like Utils.getChain()
      if (Constants.BITPAY_SUPPORTED_ETH_ERC20.includes(coin)) {
        chain = 'eth';
      } else if (Constants.CHAINS.includes(coin)) {
        chain = coin;
      } else {
        return falseWithLogWarn(`missing transaction chain for coin: ${txp.coin}`);
      }
    } else {
      if (typeof txp.chain !== 'string') return falseWithLogWarn('invalid transaction chain');
      chain = txp.chain.toLowerCase();
    }

    const isUtxoChain = Constants.UTXO_CHAINS.includes(chain);
    const isEvmChain = Constants.EVM_CHAINS.includes(chain);
    const isRippleChain = Constants.RIPPLE_CHAINS.includes(chain);
    const isSvmChain = Constants.SVM_CHAINS.includes(chain);
    if (!(isUtxoChain || isEvmChain || isRippleChain || isSvmChain)) {
      return falseWithLogWarn(`unsupported transaction chain: ${chain}`);
    }

    // A shared address/call format cannot establish which chain or network
    // the invoice requires. Require the signed metadata for every PayPro check.
    if (typeof payproOpts.chain !== 'string' || payproOpts.chain.toLowerCase() !== chain) {
      return falseWithLogWarn('signed PayPro chain does not match transaction chain');
    }
    // Network names must match exactly: builders interpret them case-sensitively.
    if (
      typeof payproOpts.network !== 'string' ||
      !['livenet', 'testnet', 'regtest'].includes(payproOpts.network) ||
      payproOpts.network !== txp.network
    ) {
      return falseWithLogWarn('signed PayPro network does not match transaction network');
    }
    // A native SOL payment is the only SVM payment this builder can safely
    // verify. Without signed currency, matching address and amount cannot
    // establish whether those units are lamports or token atomic units.
    if (isSvmChain && payproOpts.currency !== 'SOL') {
      return falseWithLogWarn('missing or unsupported signed SOL PayPro currency');
    }
    if (payproOpts.currency != null) {
      // If payproOpts.currency present
      // must be a string & must match converted txp.coin
      if (typeof payproOpts.currency !== 'string' || typeof txp.coin !== 'string') {
        return falseWithLogWarn('signed PayPro currency does not match transaction currency');
      }
      let expectedCurrency = Utils.getCurrencyCodeFromCoinAndChain(txp.coin, chain);
      // PayProV2.selectPaymentOption rewrites an outgoing 'USDP' request to
      // 'PAX' before it reaches the PayPro server, so a real signed response
      // for a `coin: 'usdp'` proposal carries currency 'PAX', not 'USDP'.
      if (expectedCurrency === 'USDP') expectedCurrency = 'PAX';
      if (payproOpts.currency !== expectedCurrency) {
        return falseWithLogWarn('signed PayPro currency does not match transaction currency');
      }
    }

    let rawOutputs = txp.outputs;
    if (!Array.isArray(rawOutputs) || rawOutputs.length === 0) {
      return falseWithLogWarn('missing transaction outputs');
    }

    // Utils.buildTx() still honors a legacy BWC <= 8.9.0 compatibility
    // field, top-level `txp.data`, by overwriting outputs[0].data with it
    // right before signing. Fold that same override into outputs[0] here,
    // on a local copy, so the calldata comparison below judges the value
    // that will actually be signed rather than the pre-override one -
    // otherwise a matching outputs[0].data could pass verification while a
    // divergent top-level txp.data silently changes what gets signed. This
    // also means only an *identical* legacy value can still pass; a
    // disagreeing one now reads as a plain calldata mismatch.
    if (isEvmChain && txp.data) {
      rawOutputs = [{ ...rawOutputs[0], data: txp.data }, ...rawOutputs.slice(1)];
    }

    const normalizedOutputs = this.normalizePayproEntries(rawOutputs);
    if (normalizedOutputs.valid === false) {
      return falseWithLogWarn(
        `transaction output at index ${normalizedOutputs.invalidEntryIndex} ` +
        `has an invalid ${normalizedOutputs.invalidField}`
      );
    }
    const outputs = normalizedOutputs.entries;

    const expectedOutputs = this.expectedPayproOutputs(chain, payproOpts.instructions);
    if (!expectedOutputs) return falseWithLogWarn('invalid PayPro instruction shape');
    const normalizedPayproInstructions = this.normalizePayproEntries(expectedOutputs);
    if (normalizedPayproInstructions.valid === false) {
      return falseWithLogWarn(
        `PayPro instruction at index ${normalizedPayproInstructions.invalidEntryIndex} ` +
        `has an invalid ${normalizedPayproInstructions.invalidField}`
      );
    }
    const payproInstructions = normalizedPayproInstructions.entries;

    if (outputs.length !== payproInstructions.length) {
      return falseWithLogWarn('transaction output and PayPro instruction counts differ');
    }

    const txpAmount = this.normalizeAtomicValue(txp.amount);
    if (txpAmount === null) return falseWithLogWarn('invalid transaction amount');
    const instructionTotal = payproInstructions.reduce((total, entry) => total + entry.amount, 0n);
    if (txpAmount !== instructionTotal) {
      return falseWithLogWarn('transaction and PayPro instruction amounts differ');
    }
    const outputTotal = outputs.reduce((total, entry) => total + entry.amount, 0n);
    if (txpAmount !== outputTotal) {
      return falseWithLogWarn('transaction amount and output total differ');
    }

    // Alternate account-chain builders can replace recipients, calldata or ordering.
    if (!isUtxoChain && (
      txp.multiTx || txp.multiSendContractAddress || txp.multisigContractAddress ||
      (txp.tokenAddress && !txp.payProUrl && !txp.isTokenSwap)
    )) {
      return falseWithLogWarn('unsupported PayPro transaction mode');
    }

    // Accept only a complete match for the resolved chain, comparing each
    // chain family's own canonical parsed destination plus whatever else in
    // that family determines what the merchant receives or how the payment
    // is attributed - never raw/lowercased strings, and never destination +
    // amount alone once calldata/tag/memo can carry payment meaning. UTXO
    // outputs are compared as an order-independent, duplicate-safe multiset
    // (change/input selection reorders them); account-chain entries are
    // compared in order, since e.g. an ERC-20 approve+pay sequence is not
    // the same transaction with its two calls swapped.
    try {
      if (isUtxoChain) {
        // The UTXO builder gives script precedence over toAddress.
        if (rawOutputs.some(output => output?.script)) {
          return falseWithLogWarn('PayPro outputs cannot override destination addresses with scripts');
        }
        const addressLib = ADDRESS_LIB_BY_CHAIN[chain];
        const normalizeAddress = (address: string) => {
          if (chain !== 'bch') return new addressLib.Address(address).toString();
          // Bind BCH addresses to the declared network. In particular, testnet
          // and regtest share legacy bytes and need this context to compare
          // correctly against their distinct CashAddr prefixes.
          try {
            return new BitcoreLibCash.Address(address, txp.network).toString();
          } catch {
            // This BCH fork uses different legacy version bytes. Also accept
            // conventional Bitcoin-style BCH legacy encodings.
            return BitcoreLibCash.Address.fromObject(new Bitcore.Address(address, txp.network).toObject()).toString();
          }
        };
        if (this.payproEntrySetsMatch(outputs, payproInstructions, normalizeAddress)) return true;
        return falseWithLogWarn(`${chain.toUpperCase()} outputs do not match PayPro instructions`);
      }

      if (isEvmChain) {
        // The builder permits an explicit chainId to override chain/network.
        const provider = Transactions.get({ chain }) as { getChainId(network: string): number };
        const expectedChainId = provider.getChainId(txp.network);
        if (!Number.isInteger(expectedChainId) || expectedChainId <= 0) {
          return falseWithLogWarn('unsupported EVM chain and network');
        }
        if (txp.chainId && !this.atomicValuesEqual(txp.chainId, expectedChainId)) {
          return falseWithLogWarn('EVM chain ID does not match transaction chain and network');
        }
        // Native transfers need no calldata. A token-labeled proposal without
        // any call data would instead serialize a native-asset transfer.
        const nativeCoins: Record<string, string[]> = {
          eth: ['eth'], matic: ['matic', 'pol'], arb: ['eth'],
          base: ['eth'], op: ['eth'], arc: ['arc']
        };
        if (
          !nativeCoins[chain].includes(txp.coin?.toLowerCase()) &&
          !payproInstructions.some(entry => typeof entry.raw?.data === 'string' && entry.raw.data.length > 2)
        ) {
          return falseWithLogWarn('token payment has no EVM calldata');
        }
        const compareCalldata = (output: PayproEntry, instruction: PayproEntry) =>
          this.normalizeEvmCalldata(output.raw?.data) === this.normalizeEvmCalldata(instruction.raw?.data);
        if (this.accountEntriesMatch(outputs, payproInstructions, this.normalizeEvmAddress, compareCalldata)) {
          return true;
        }
        return falseWithLogWarn(`${chain.toUpperCase()} outputs do not match PayPro instructions`);
      }

      if (isRippleChain) {
        // Match the XRP builder's legacy `type` fallback exactly.
        const txType = txp.txType === undefined ? txp.type : txp.txType;
        if (txType != null && (typeof txType !== 'string' || txType.toLowerCase() !== 'payment')) {
          return falseWithLogWarn('unsupported XRP transaction type');
        }
        // This builder creates direct native XRP payments, which cannot deliver less than Amount.
        // Flags are not signed PayPro payment requirements.
        if (
          this.accountEntriesMatch(outputs, payproInstructions, this.normalizeRippleAddress) &&
          this.ripplePaymentDetailsMatch(txp, payproInstructions[0]?.raw)
        ) {
          return true;
        }
        return falseWithLogWarn('XRP outputs do not match PayPro instructions');
      }

      if (isSvmChain) {
        // The SOL builder must create native transfers from these outputs.
        if (txp.category != null && (typeof txp.category !== 'string' || txp.category.toLowerCase() !== 'transfer')) {
          return falseWithLogWarn('unsupported SOL transaction category');
        }
        if (txp.txInstructions != null) return falseWithLogWarn('unsupported SOL custom instructions');
        // With payProUrl, Utils.buildTx selects the native SOL provider even
        // when a tokenAddress is present. A token-labeled proposal cannot be
        // accepted until its actual SPL transfer is verified.
        if (typeof txp.coin !== 'string' || txp.coin.toLowerCase() !== 'sol' || txp.tokenAddress || txp.isTokenSwap) {
          return falseWithLogWarn('unsupported SOL PayPro asset');
        }
        if (
          this.accountEntriesMatch(outputs, payproInstructions, this.normalizeSolAddress) &&
          this.solPaymentDetailsMatch(txp, payproInstructions[0]?.raw)
        ) {
          return true;
        }
        return falseWithLogWarn('SOL outputs do not match PayPro instructions');
      }
    } catch {
      return falseWithLogWarn(`invalid ${chain.toUpperCase()} address or instruction data`);
    }
    return falseWithLogWarn(`unsupported transaction chain: ${chain}`);
  }

  /**
   * Read every signed output, not the first-output aliases added by PayProV2.
   * Retain normalized-only instructions for older callers, but never fall back
   * to aliases when raw fields are present, even if those fields are malformed.
   */
  private static expectedPayproOutputs(chain: string, instructions: any[]): any[] | undefined {
    const isEvm = Constants.EVM_CHAINS.includes(chain);
    const isSinglePayment = Constants.RIPPLE_CHAINS.includes(chain) || Constants.SVM_CHAINS.includes(chain);
    if (isSinglePayment && instructions.length !== 1) return;

    const outputs: any[] = [];
    for (const instruction of instructions) {
      if (!instruction || typeof instruction !== 'object') return;
      if (isEvm) {
        outputs.push('to' in instruction || 'value' in instruction
          ? { toAddress: instruction.to, amount: instruction.value, data: instruction.data }
          : instruction);
      } else if ('outputs' in instruction) {
        if (!Array.isArray(instruction.outputs) || !instruction.outputs.length) return;
        if (isSinglePayment && instruction.outputs.length !== 1) return;
        for (const output of instruction.outputs) {
          outputs.push({ ...output, toAddress: output?.address });
        }
      } else {
        outputs.push(instruction);
      }
    }
    return outputs;
  }

  /**
   * Returns normalized entries or identifies the index and field of the first invalid entry.
   */
  private static normalizePayproEntries(entries: any[]): PayproEntriesNormalizationResult {
    const normalizedEntries: PayproEntry[] = [];
    for (const [index, entry] of entries.entries()) {
      if (typeof entry?.toAddress !== 'string' || entry.toAddress.trim() === '') {
        return {
          valid: false,
          invalidEntryIndex: index,
          invalidField: 'destination address'
        };
      }

      const amount = this.normalizeAtomicValue(entry.amount);
      if (amount === null) {
        return {
          valid: false,
          invalidEntryIndex: index,
          invalidField: 'amount'
        };
      }

      normalizedEntries.push({ toAddress: entry.toAddress, amount, raw: entry });
    }
    return { valid: true, entries: normalizedEntries };
  }

  /**
   * Returns true if both args are empty arrays - should be handled upstream
   */
  private static payproEntrySetsMatch(
    outputs: PayproEntry[],
    instructions: PayproEntry[],
    normalizeAddress: (address: string) => string
  ): boolean {
    if (outputs.length !== instructions.length) return false;

    const entriesSortCompareFn = (entry1: { toAddress: string; amount: bigint }, entry2: { toAddress: string; amount: bigint }) => {
      if (entry1.toAddress !== entry2.toAddress) {
        return entry1.toAddress < entry2.toAddress ? -1 : 1;
      }
      if (entry1.amount === entry2.amount) return 0;
      return entry1.amount < entry2.amount ? -1 : 1;
    };
    const normalizeAndSort = (entries: PayproEntry[]) => entries
      .map(entry => ({
        toAddress: normalizeAddress(entry.toAddress),
        amount: entry.amount
      }))
      .sort(entriesSortCompareFn);

    const normalizedOutputs = normalizeAndSort(outputs);
    const normalizedInstructions = normalizeAndSort(instructions);
    return normalizedOutputs.every((output, index) =>
      output.toAddress === normalizedInstructions[index].toAddress &&
      output.amount === normalizedInstructions[index].amount
    );
  }

  /**
   * Order-sensitive account-chain match: address and amount must agree at
   * every index, plus any family-specific `compareExtra` field (e.g. EVM
   * calldata). Unlike UTXO outputs, account-chain entries are an ordered
   * sequence of calls/payments, so a reordering of otherwise-identical
   * entries is a different transaction and must not compare equal.
   */
  private static accountEntriesMatch(
    outputs: PayproEntry[],
    instructions: PayproEntry[],
    normalizeAddress: (address: string) => string,
    compareExtra?: (output: PayproEntry, instruction: PayproEntry, index: number) => boolean
  ): boolean {
    if (outputs.length !== instructions.length) return false;
    for (let i = 0; i < outputs.length; i++) {
      if (normalizeAddress(outputs[i].toAddress) !== normalizeAddress(instructions[i].toAddress)) return false;
      if (outputs[i].amount !== instructions[i].amount) return false;
      if (compareExtra && !compareExtra(outputs[i], instructions[i], i)) return false;
    }
    return true;
  }

  /**
   * Canonicalizes an EVM address via EIP-55 checksum validation. Accepts
   * all-lowercase, all-uppercase, and correctly-checksummed mixed-case
   * forms as equivalent; rejects an incorrectly-checksummed mixed-case
   * address rather than silently accepting it.
   */
  private static normalizeEvmAddress(address: string): string {
    if (!Web3.utils.isAddress(address)) throw new Error('invalid EVM address');
    return Web3.utils.toChecksumAddress(address);
  }

  /**
   * Canonicalizes EVM calldata for comparison (case-insensitive hex),
   * rejecting anything that isn't well-formed `0x`-prefixed hex so that two
   * identical malformed strings don't compare equal merely by coincidence.
   * `null`/`undefined` (no calldata) normalizes to `null`.
   */
  private static normalizeEvmCalldata(data: any): string | null {
    if (data == null) return null;
    if (typeof data !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(data)) {
      throw new Error('invalid EVM calldata');
    }
    return data.toLowerCase();
  }

  /**
   * XRP addresses are case-sensitive base58check; there is no alternate
   * encoding to normalize between, so this only validates and passes the
   * address through unchanged.
   */
  private static normalizeRippleAddress(address: string): string {
    if (!CWCValidation.validateAddress('xrp', 'livenet', address)) throw new Error('invalid XRP address');
    return address;
  }

  /**
   * SOL addresses are case-sensitive base58; there is no alternate encoding
   * to normalize between, so this only validates and passes the address
   * through unchanged.
   */
  private static normalizeSolAddress(address: string): string {
    if (!CWCValidation.validateAddress('sol', 'livenet', address)) throw new Error('invalid SOL address');
    return address;
  }

  /**
   * XRP payment meaning isn't fully captured by destination+amount: the app
   * copies the PayPro instruction's destination tag and invoice ID onto the
   * top-level transaction proposal (`txp.destinationTag`/`txp.invoiceID`),
   * and both route the payment to a specific account holder behind a shared
   * XRP address. Compares those against the extracted signed output.
   */
  private static ripplePaymentDetailsMatch(txp: any, signedOutput: any): boolean {
    // The builder currently omits tag zero, so it cannot fulfill this invoice.
    if (this.normalizeAtomicValue(signedOutput?.destinationTag) === 0n) return false;
    return this.optionalAtomicValuesEqual(txp.destinationTag, signedOutput?.destinationTag) &&
      this.optionalStringsEqual(txp.invoiceID, signedOutput?.invoiceID);
  }

  /**
   * SOL payment meaning isn't fully captured by destination+amount either:
   * the app maps the PayPro instruction's `outputs[0].invoiceID` to
   * `txp.memo`, which is serialized on-chain as a memo instruction.
   */
  private static solPaymentDetailsMatch(txp: any, signedOutput: any): boolean {
    return this.optionalStringsEqual(txp.memo, signedOutput?.invoiceID);
  }

  /**
   * An output's createAta adds a Create to the signed transaction that the sender pays rent for, and
   * names who owns the new account. The server must not add, drop, or change one. rentLamports isn't
   * compared: it's BWS's balance bookkeeping and doesn't reach the transaction.
   */
  private static createAtaEqual(returned, requested): boolean {
    if (returned == null || requested == null) return returned == null && requested == null;
    return typeof requested.owner === 'string' && returned.owner === requested.owner &&
      this.optionalStringsEqual(returned.tokenProgram, requested.tokenProgram);
  }
}
