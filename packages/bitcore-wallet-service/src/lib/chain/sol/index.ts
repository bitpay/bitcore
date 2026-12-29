import { SolKit, SolanaProgram, Transactions, Utils, Validation } from '@bitpay-labs/crypto-wallet-core';
import _ from 'lodash';
import { IChain } from '../../../types/chain';
import { WalletWithOpts } from '../../blockchainexplorers/v8';
import { Common } from '../../common';
import { Defaults } from '../../common/defaults';
import { ClientError } from '../../errors/clienterror';
import { Errors } from '../../errors/errordefinitions';
import logger from '../../logger';
import { IWallet, TxProposal, Wallet } from '../../model';
import { IAddress } from '../../model/address';
import { WalletService } from '../../server';

export class SolChain implements IChain {
  chain: string;

  constructor() {
    this.chain = 'SOL';
  }

  private convertBitcoreBalance(bitcoreBalance, locked, minRent = Defaults.MIN_SOL_BALANCE) {
    const { confirmed, balance } = bitcoreBalance;
    let activatedLocked = locked;
  
    if (balance > 0) {
      activatedLocked = locked + minRent;
    }
    const convertedBalance = {
      totalAmount: balance,
      totalConfirmedAmount: confirmed,
      lockedAmount: activatedLocked,
      lockedConfirmedAmount: activatedLocked,
      reserve: balance > 0 ? minRent : 0,
      availableAmount: balance - activatedLocked,
      availableConfirmedAmount: confirmed - activatedLocked,
      byAddress: [] as any[]
    };
    return convertedBalance;
  }

  getWalletBalance(server: WalletService, wallet: Wallet, opts: { tokenAddress?: string }, cb) {
    const bc = server._getBlockchainExplorer(wallet.chain || wallet.coin, wallet.network);
    if (!bc) return cb(new Error('Could not get blockchain explorer instance'));

    if (opts.tokenAddress) {
      (wallet as WalletWithOpts).tokenAddress = opts.tokenAddress;
    }

    bc.getBalance(wallet as WalletWithOpts, (err, balance) => {
      if (err) {
        return cb(err);
      }
      bc.getRentMinimum(null, (err, reserve) => {
        if (err) {
          return cb(err);
        }
        // getPendingTxs returns all txps when given a native currency
        server.getPendingTxs(opts, (err, txps) => {
          if (err) return cb(err);
          const { fees, amounts } = txps.reduce((acc, txp) => {
            // Add gas used for tokens when getting native balance
            if (!opts.tokenAddress) {
              acc.fees += txp.fee ? BigInt(txp.fee) : 0n;
              // SPL proposals that create the recipient's ATA also spend SOL on its rent. Locking it keeps
              // concurrent proposals from committing more SOL than the wallet holds.
              acc.fees += getCreateAtaRentLamports(txp.outputs);
            }
            
            // Filter tokens when getting native balance
            if (!(txp.tokenAddress && !opts.tokenAddress)) {
              acc.amounts += txp.amount ? BigInt(txp.amount) : 0n;
            }
            
            return acc;
          }, { fees: 0n, amounts: 0n });

          const lockedSum = Number(amounts + fees) || 0;  // previously set to 0 if opts.multisigContractAddress
          const reserveAmount = opts.tokenAddress ? 0 : reserve;
          const convertedBalance = this.convertBitcoreBalance(balance, lockedSum, reserveAmount);
          server.storage.fetchAddressesPage(server.walletId, { limit: 1 }, (err, addresses?: IAddress[]) => {
            if (err) return cb(err);
            if (addresses!.length > 0) {
              const byAddress = [
                {
                  address: addresses![0].address,
                  path: addresses![0].path,
                  amount: convertedBalance.totalAmount
                }
              ];
              convertedBalance.byAddress = byAddress;
            }
            return cb(null, convertedBalance);
          });
        });
      });
    });
  }

  getFee(server, wallet, opts) {
    return new Promise(resolve => {
      const numSignatures = opts.numSignatures || 1;
      const feePerKb = Defaults.SOL_BASE_FEE; // Fee per signature in lamports
      let fee = feePerKb * numSignatures;
      if (opts.priorityFee) {
        fee += this.getPriorityFee(opts);
      }
      return resolve({ fee, feePerKb });
    });
  }

  /**
   * Lamports charged on top of the signature fee when a priority fee is set:
   * ceil(micro-lamports per compute unit * compute unit limit / 1e6).
   * Without computeUnits the runtime reserves a fixed limit per instruction, so count the
   * instructions CWC builds for a transfer: one per recipient, one per ATA it creates for a
   * recipient (createAta), plus one for a memo.
   */
  private getPriorityFee({ priorityFee, computeUnits, outputs = [] as any[], memo }) {
    const microLamportsPerUnit = Math.max(Defaults.SOL_MIN_PRIORITY_FEE, priorityFee);
    const createAtaInstructionsCount = outputs.filter(output => output.createAta != null).length;
    const instructions = Math.max(outputs.length, 1) + createAtaInstructionsCount + (memo ? 1 : 0);
    const units = computeUnits || Math.min(Defaults.SOL_MAX_COMPUTE_UNITS, Defaults.SOL_COMPUTE_UNITS_PER_INSTRUCTION * instructions);
    return Math.ceil(microLamportsPerUnit * units / 1e6);
  }

  isPrePublishRawBound(txp) {
    return Common.Utils.isPrePublishRawBound(this, txp);
  }

  getBitcoreTx(txp, opts = { signed: true }) {
    const {
      data,
      outputs,
      payProUrl,
      tokenAddress,
      isTokenSwap,
      multiTx
    } = txp;
    if (multiTx) {
      throw Errors.MULTI_TX_UNSUPPORTED;
    }
    const isSPL = tokenAddress && !payProUrl && !isTokenSwap;
    const chain = isSPL ? `${this.chain}SPL` : this.chain;
    const recipients = outputs.map(output => {
      const recipient: { amount: any; address: string; data: any; createAta?: { owner: string; tokenProgram?: string } } = {
        amount: output.amount,
        address: output.toAddress,
        data: output.data
      };
      if (output.createAta) {
        // rentLamports is BWS bookkeeping, not part of the transaction.
        const { owner, tokenProgram } = output.createAta;
        recipient.createAta = { owner, tokenProgram };
      }
      return recipient;
    });
    if (data) {
      recipients[0].data = data;
    }

    const unsignedTxs = [Transactions.create({ ...txp, chain, recipients })];
    const tx = {
      uncheckedSerialize: () => unsignedTxs,
      txid: () => txp.txid,
      toObject: () => {
        const ret = _.clone(txp);
        ret.outputs[0].satoshis = ret.outputs[0].amount;
        return ret;
      },
      getFee: () => {
        return txp.fee;
      },
      getChangeOutput: () => null
    };

    if (opts.signed) {
      const sigs = txp.getCurrentSignatures();
      for (const x of sigs) {
        this.addSignaturesToBitcoreTx(tx, txp.inputs, txp.inputPaths, x.signatures, x.xpub);
      } 
    }

    return tx;
  }

  addSignaturesToBitcoreTx(tx, _inputs, _inputPaths, signatures, _xpub) {
    if (signatures.length === 0) {
      throw new Error('Signatures Required');
    }

    const unsignedTxs = tx.uncheckedSerialize();
    const signedTxs: any[] = [];
    for (let index = 0; index < signatures.length; index++) {
      const signed = Transactions.applySignature({
        chain: this.chain,
        tx: unsignedTxs[index],
        signature: signatures[index]
      }); // expected to be in raw string format
      signedTxs.push(signed);
      tx.id = Transactions.getHash({ tx: signed, chain: this.chain });
    }
    tx.uncheckedSerialize = () => signedTxs;
  }

  getTransactionCount(server, wallet, from) {
    return new Promise((resolve, reject) => {
      server._getTransactionCount(wallet, from, (err, count) => {
        if (err) return reject(err);
        return resolve(count);
      });
    });
  }

  getWalletSendMaxInfo(server: WalletService, wallet, opts, cb) {
    server.getBalance({}, (err, balance) => {
      if (err) return cb(err);
      const { availableAmount } = balance;
      const sigs = opts.numSignatures || 1;
      const fee = sigs * Defaults.SOL_BASE_FEE;
      return cb(null, {
        utxosBelowFee: 0,
        amountBelowFee: 0,
        amount: availableAmount - fee,
        feePerKb: opts.feePerKb,
        fee
      });
    });
  }

  checkValidTxAmount(output): boolean {
    try {
      if (
        output.amount == null ||
        output.amount < 0 ||
        isNaN(output.amount) ||
        Utils.toHex(output.amount) !== '0x' + BigInt(output.amount).toString(16)
      ) {
        logger.warn('output.amount is not a valid value: ' + output.amount);
        return false;
      }
      return true;
    } catch (err) {
      logger.warn(`Invalid output amount (${output.amount}) in checkValidTxAmount: %o`, err);
      return false;
    }
  }

  checkTx(txp) {
    try {
      const tx = this.getBitcoreTx(txp);
      // CWC compiles a transaction of any size, and an oversized one is only rejected at broadcast. By then
      // the proposal has locked its fee and any createAta rent, so measure it here instead. Unsigned
      // signatures are encoded as zero bytes, so the size is final.
      for (const rawTx of tx.uncheckedSerialize()) {
        if (Buffer.from(rawTx, 'base64').length > SolKit.LEGACY_TRANSACTION_SIZE_LIMIT) {
          return Errors.TX_MAX_SIZE_EXCEEDED;
        }
      }
    } catch (ex) {
      logger.debug('Error building Bitcore transaction: %o', ex);
      return ex;
    }

    return null;
  }

  selectTxInputs(server: WalletService, txp: TxProposal, wallet: IWallet, opts: { tokenAddress?: string }, cb) {
    server.getBalance({ wallet, tokenAddress: opts?.tokenAddress }, (err, balance) => {
      if (err) return cb(err);
      const { totalAmount, availableAmount } = balance;
      // calculate how much space is needed to find rent amount
      const minRentException = opts.tokenAddress ? 0 : Defaults.MIN_SOL_BALANCE;
      if (totalAmount - minRentException < txp.getTotalAmountBigInt()) {
        return cb(Errors.INSUFFICIENT_FUNDS);
      } else if (availableAmount < txp.getTotalAmountBigInt()) {
        return cb(Errors.LOCKED_FUNDS);
      } else if (opts.tokenAddress) {
        // SPL fees are paid in SOL. Fetch the native balance without opts.wallet,
        // since getWalletBalance leaves tokenAddress set on that object.
        server.getBalance({}, (err, solBalance) => {
          if (err) return cb(err);
          // The SOL side also pays the rent for any ATAs this proposal creates.
          const requiredSol = Number(txp.fee) + Number(getCreateAtaRentLamports(txp.outputs));
          if (solBalance.totalAmount < requiredSol) {
            return cb(this.getFeeError('INSUFFICIENT_SOL_FEE', requiredSol));
          } else if (solBalance.availableAmount < requiredSol) {
            return cb(this.getFeeError('LOCKED_SOL_FEE', requiredSol));
          } else {
            return cb(this.checkTx(txp));
          }
        });
      } else if (availableAmount - txp.fee < txp.getTotalAmountBigInt()) {
        return cb(this.getFeeError('INSUFFICIENT_FUNDS_FOR_FEE', txp.fee));
      } else {
        return cb(this.checkTx(txp));
      }
    });
  }

  private getFeeError(code: 'INSUFFICIENT_SOL_FEE' | 'LOCKED_SOL_FEE' | 'INSUFFICIENT_FUNDS_FOR_FEE', requiredFee: number) {
    return new ClientError(
      Errors.codes[code],
      `${Errors[code].message}. RequiredFee: ${requiredFee}`,
      {
        requiredFee
      }
    );
  }

  /**
   * Checks outputs that ask CWC to create the recipient's ATA (createAta). CWC builds the Create from
   * these fields without checking them (its build is synchronous and PDA derivation isn't), and the
   * sender pays the rent, so a bad field would fund an account nobody asked for or strand the tokens.
   */
  async validateCreateAta(_wallet: IWallet, opts) {
    const outputs = (opts.outputs || []).filter(output => output.createAta != null);
    if (!outputs.length) return;

    // Only the SPL build path (see getBitcoreTx) adds the Create; any other path would drop it silently.
    if (!opts.tokenAddress || opts.payProUrl || opts.isTokenSwap) {
      throw new ClientError('createAta is only supported for SPL token transfers');
    }
    if (outputs.length > Defaults.SOL_MAX_CREATE_ATA_PER_TX) {
      throw new ClientError(`createAta is limited to ${Defaults.SOL_MAX_CREATE_ATA_PER_TX} outputs per proposal`);
    }
    const atas = new Set<string>();
    for (const output of outputs) {
      const { owner, tokenProgram, rentLamports } = output.createAta;
      if (typeof owner !== 'string' || !SolKit.isAddress(owner)) {
        throw new ClientError('createAta.owner must be a valid address');
      }
      // An off-curve owner is a program-derived address, e.g. an ATA passed in place of its wallet.
      // A nested ATA can be recovered, but only with a separate recovery transaction. Another program's
      // PDA can only be spent by that program, so a payout there may be unrecoverable.
      if (SolKit.isOffCurveAddress(owner)) {
        throw new ClientError('createAta.owner must be an on-curve wallet address');
      }

      // Token programs a createAta output may name. Only the classic Token program for now (used by USDC & USDT)
      // Token-2022 mints can carry extensions that change the account size and transfer semantics, and nothing here handles them yet.
      if (tokenProgram !== undefined && ![SolanaProgram.Token.TOKEN_PROGRAM_ADDRESS as string].includes(tokenProgram)) {
        throw new ClientError('createAta.tokenProgram is not supported');
      }
      if (!Common.Utils.isUnsignedIntegerish(rentLamports) || Number(rentLamports) <= 0) {
        throw new ClientError('createAta.rentLamports must be a positive integer');
      }
      if (!await Utils.Sol.isAtaFor({ address: output.toAddress, owner, mint: opts.tokenAddress, tokenProgram })) {
        throw new ClientError('createAta requires toAddress to be the associated token account of owner');
      }
      // The Create is not idempotent, so a second Create for the same ATA would fail the whole transaction.
      if (atas.has(output.toAddress)) {
        throw new ClientError('createAta can only create each associated token account once');
      }
      atas.add(output.toAddress);
    }
  }

  validateAddress(wallet, inaddr, opts) {
    const chain = this.chain.toLowerCase();
    const isValidTo = Validation.validateAddress(chain, wallet.network, inaddr);
    if (!isValidTo) {
      throw Errors.INVALID_ADDRESS;
    }
    const isValidFrom = Validation.validateAddress(chain, wallet.network, opts.from);
    if (!isValidFrom) {
      throw Errors.INVALID_ADDRESS;
    }
    return;
  }

  addressFromStorageTransform(network, address): void {
    if (network != 'livenet') {
      const x = address.address.indexOf(':' + network);
      if (x >= 0) {
        address.address = address.address.substr(0, x);
      }
    }
  }

  addressToStorageTransform(network, address): void {
    if (network != 'livenet') address.address += ':' + network;
  }


  getRentMinimum(server: WalletService, wallet: IWallet, space: number, cb: (err?, reserve?: number) => void) {
    const bc = server._getBlockchainExplorer(wallet.chain || wallet.coin, wallet.network);
    if (!bc) return cb(new Error('Could not get blockchain explorer instance'));
    bc.getRentMinimum(space, (err, reserve) => {
      if (err) {
        return cb(err);
      }
      return cb(null, reserve);
    });
  }

  refreshTxData(server: WalletService, txp, _opts, cb) {
    if ((txp.blockHeight || txp.blockHash) && txp.isRepublishEnabled()) {
      server._getBlockchainHeight(txp.chain, txp.network, (err, height, hash) => {
        if (err) return cb(err);
        txp.blockHeight = height;
        txp.blockHash = hash;
        return cb(null, txp);
      });
    } else {
      return cb(null, txp);
    }
  }

  getReserve(server: WalletService, wallet: IWallet, cb: (err?, reserve?: number) => void) {
    return cb(null, 0);
  }

  getSizeSafetyMargin() {
    return 0;
  }

  getInputSizeSafetyMargin() {
    return 0;
  }

  notifyConfirmations() {
    return false;
  }

  supportsMultisig() {
    return false;
  }

  supportsThresholdsig() {
    return false; // TODO: need to add EDDSA support to bitcore-tss
  }

  isUTXOChain() {
    return false;
  }

  isSingleAddress() {
    return true;
  }

  getDustAmountValue() {
    return 0;
  }

  getChangeAddress() { }

  checkDust(_output, _opts) { }

  checkScriptOutput(_output) { }

  onCoin(_coin) {
    return null;
  }

  convertFeePerKb(p, feePerKb) {
    return [p, feePerKb];
  }

  checkTxUTXOs(server, txp, opts, cb) {
    return cb();
  }

  checkUtxos(_opts) { }

  onTx(_tx) {
    return null;
  }
}

/** Rent the sender pays for the ATAs a proposal creates (outputs with createAta). */
function getCreateAtaRentLamports(outputs: Array<{ createAta?: { rentLamports?: any } }> = []): bigint {
  return outputs.reduce((sum, output) => sum + BigInt(output.createAta?.rentLamports ?? 0), 0n);
}