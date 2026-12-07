import { Web3 } from '@bitpay-labs/crypto-wallet-core';
import * as request from 'request';
import config from '../config';
import { ClientError } from '../lib/errors/clienterror';
import logger from '../lib/logger';
import { checkRequired } from '../lib/server';
import { Storage } from '../lib/storage';

// MoonPay swaps are served by the swaps.xyz API (https://docs.swaps.xyz)
const QUOTE_PARAMS = [
  'srcChainId',
  'srcToken',
  'dstChainId',
  'dstToken',
  'amount',
  'swapDirection',
  'slippage',
  'refundTo',
  'returnDepositAddress'
];

const SWAP_DIRECTIONS = ['exact-amount-in', 'exact-amount-out'];

const ACTION_PARAMS = [
  'actionType',
  'sender',
  'recipient',
  ...QUOTE_PARAMS
];

// swaps.xyz answers these with HTTP 400. They are an outcome of the quote, not a failure of the request,
// so they are the only upstream errors a client gets to tell apart: BWS answers 400 with code
// MOONPAY_SWAP_ERROR and the swaps.xyz code in messageData. The message is ours, not the upstream one
const BUSINESS_ERROR_CODE = 'MOONPAY_SWAP_ERROR';
const BUSINESS_ERRORS: { [code: string]: string } = {
  AMOUNT_TOO_LOW: 'The amount is below the minimum for this swap',
  AMOUNT_TOO_HIGH: 'The amount is above the maximum for this swap',
  NO_AVAILABLE_ROUTE: 'No route available for this swap',
  INSUFFICIENT_LIQUIDITY: 'Insufficient liquidity for this swap',
  UNSUPPORTED_NETWORK: 'Unsupported network',
  UNSUPPORTED_NETWORK_PAIR: 'Unsupported network pair',
  UNSUPPORTED_NETWORK_TOKEN_PAIR: 'Unsupported token pair'
};

const BUSINESS_ERROR_DETAILS = ['minAmount', 'maxAmount'];

// The rest of the upstream status (sender, recipient, refund address, usd value...) stays in BWS
const STATUS_FIELDS = [
  'txId',
  'status',
  'srcChainId',
  'dstChainId',
  'srcTxHash',
  'dstTxHash',
  'refundTxHash',
  'estimatedSecondsRemaining'
];

const MAX_TX_REF_LENGTH = 256;
const MAX_APP_FEE_BPS = 10000;
const MAX_ADDRESS_LENGTH = 256;

export class MoonpaySwapService {
  request: any = request;
  storage: Storage;

  constructor(storage) {
    this.storage = storage;
  }

  private moonpaySwapGetKeys(req) {
    const swapCryptoConfig = config.services?.swapCrypto;
    if (swapCryptoConfig?.disabled || swapCryptoConfig?.moonpay?.disabled) {
      throw new ClientError('Moonpay Swap is disabled');
    }
    if (!config.moonpaySwap) throw new Error('Moonpay Swap missing credentials');

    let env: 'sandbox' | 'production' | 'sandboxWeb' | 'productionWeb';
    env = req.body.env === 'production' ? 'production' : 'sandbox';
    if (req.body.context === 'web') {
      env += 'Web';
    }

    delete req.body.env;
    delete req.body.context;

    if (!config.moonpaySwap[env]) throw new Error('Moonpay Swap missing credentials');

    const keys: {
      API: string;
      API_KEY: string;
    } = {
      API: config.moonpaySwap[env].api,
      API_KEY: config.moonpaySwap[env].apiKey
    };

    return keys;
  }

  // The app fee comes from config.moonpaySwap.appFee only: what the client sends is ignored.
  // It is sent on both getQuote and getAction, so the quoted amount is priced with the same fee the
  // swap executes at. swaps.xyz pays it to an EVM address. Without a valid fee in the config nothing
  // is sent, and swaps.xyz charges the fee set for the application in its console
  private getAppFees(): string | undefined {
    const appFee = config.moonpaySwap?.appFee;
    if (!appFee?.receiverAddress) return undefined;

    const { bps, receiverAddress } = appFee;
    const isValidBps = Number.isInteger(bps) && bps > 0 && bps <= MAX_APP_FEE_BPS;
    const isValidAddress = typeof receiverAddress === 'string' && /^0x[0-9a-fA-F]{40}$/.test(receiverAddress);
    if (!isValidBps || !isValidAddress) {
      logger.warn('Moonpay Swap app fee is misconfigured and was not sent');
      return undefined;
    }
    return JSON.stringify([{ bps, receiverAddress }]);
  }

  private withAppFees(qs: string): string {
    const appFees = this.getAppFees();
    return appFees ? qs + '&' + new URLSearchParams({ appFees }).toString() : qs;
  }

  // amount is in base units and slippage in basis points
  private hasValidSwapParams(body): boolean {
    if (!/^[1-9]\d*$/.test(String(body.amount))) return false;
    if (!SWAP_DIRECTIONS.includes(body.swapDirection)) return false;
    if (body.slippage !== undefined && !/^\d+$/.test(String(body.slippage))) return false;
    if (body.slippage !== undefined && Number(body.slippage) > 10000) return false;
    return true;
  }

  // txId and txHash can't be anything but a plain string
  private isValidTxRef(value): boolean {
    return typeof value === 'string' && value.length > 0 && value.length <= MAX_TX_REF_LENGTH;
  }

  // Rebuilds the error from scratch so nothing but the whitelisted fields leaves BWS
  private getBusinessError(body): ClientError | undefined {
    const code = body?.success === false ? body.error?.code : undefined;
    if (typeof code !== 'string' || !Object.prototype.hasOwnProperty.call(BUSINESS_ERRORS, code)) return undefined;

    const messageData: { code: string; minAmount?: number | string; maxAmount?: number | string } = { code };
    for (const key of BUSINESS_ERROR_DETAILS) {
      const value = body.error.details?.[key];
      const isAmount =
        typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' && /^\d+(\.\d+)?$/.test(value);
      if (isAmount) messageData[key] = value;
    }
    return new ClientError(BUSINESS_ERROR_CODE, BUSINESS_ERRORS[code], messageData);
  }

  private isErrorEnvelope(body): boolean {
    return body?.success === false && !Array.isArray(body);
  }

  // The forms an address of the swap can be stored with in BWS. EVM addresses are stored checksummed,
  // and swaps.xyz may answer them in any case. Every other chain is compared as is
  private getAddressForms(address): string[] {
    if (typeof address !== 'string' || !address.length || address.length > MAX_ADDRESS_LENGTH) return [];
    const forms = [address];
    if (/^0x[0-9a-fA-F]{40}$/.test(address)) {
      forms.push(Web3.utils.toChecksumAddress(address.toLowerCase()), address.toLowerCase());
    }
    return forms;
  }

  // A swap belongs to the wallets it moves funds from or to: the wallet owns it if the sender,
  // the refund address or the recipient is one of the addresses BWS created for it.
  // The addresses are read from the swaps.xyz status, so a status without them belongs to nobody
  private isSwapOwner(walletId: string, status): Promise<boolean> {
    if (!walletId || !status || typeof status !== 'object') return Promise.resolve(false);
    const actionRequest = status.actionRequest && typeof status.actionRequest === 'object' ? status.actionRequest : {};
    const addresses = [
      ...new Set(
        [status.sender, actionRequest.sender, actionRequest.refundTo, actionRequest.recipient].flatMap(address =>
          this.getAddressForms(address)
        )
      )
    ];
    if (!addresses.length) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      this.storage.fetchAddressesByWalletId(walletId, addresses, (err, result) => {
        if (err) return reject(err);
        return resolve(Array.isArray(result) && result.length > 0);
      });
    });
  }

  // Asks swaps.xyz for the status of a swap and only returns it if the swap belongs to the wallet.
  // A swap of another wallet fails like a swap that doesn't exist
  private async getOwnedStatus(
    keys: { API: string; API_KEY: string },
    walletId: string,
    ref: { txId?: string; txHash?: string; chainId?: any },
    failedMsg: string
  ): Promise<any> {
    // The txId is the only reference sent when present, so it can't vouch for the hash of another swap
    const byTxId = ref.txId !== undefined;
    const qs = this.getQueryString(ref, byTxId ? ['txId'] : ['txHash', 'chainId']);
    const status = await this.moonpaySwapRequest('get', keys, `/getStatus?${qs}`, {
      failedMsg,
      emptyMsg: failedMsg
    });

    if (byTxId && status?.txId !== undefined && status?.txId !== null && status.txId !== ref.txId) {
      throw new ClientError(failedMsg);
    }
    let isOwner = false;
    try {
      isOwner = await this.isSwapOwner(walletId, status);
    } catch (err) {
      logger.error(`Moonpay Swap owner could not be checked: ${err?.message || err}`);
    }
    if (!isOwner) {
      throw new ClientError(failedMsg);
    }
    return status;
  }

  private getQueryString(body, allowedParams: string[]): string {
    const qs = new URLSearchParams();
    for (const param of allowedParams) {
      const value = body?.[param];
      if (value === undefined || value === null || value === '') continue;
      qs.append(param, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
    return qs.toString();
  }

  private moonpaySwapRequest(
    method: 'get' | 'post',
    keys: { API: string; API_KEY: string },
    uriPath: string,
    opts: { body?: any; failedMsg: string; emptyMsg: string; allowBusinessErrors?: boolean }
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      const headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'x-api-key': keys.API_KEY
      };

      const URL: string = keys.API + uriPath;
      // Log the path only: the query string carries wallet addresses
      const logURL: string = keys.API + uriPath.split('?')[0];
      // A redirect would re-send x-api-key to another host
      const requestOpts: any = { headers, json: true, timeout: 30000, followRedirect: false };
      if (opts.body) requestOpts.body = opts.body;

      this.request[method](URL, requestOpts, (err, data) => {
        if (err) {
          // Some request errors quote the full URL, query string included
          const errMsg = String(err.message || err).replace(/\?[^\s"']*/g, '');
          logger.error(`Moonpay Swap request failed with error (${logURL}): ${err.code || ''} ${errMsg}`);
          return reject(new ClientError(opts.failedMsg));
        } else {
          if (data.statusCode >= 300 && data.statusCode < 400) {
            logger.warn(`Moonpay Swap request redirected with status code ${data.statusCode}: ${logURL}`);
            return reject(new ClientError(opts.failedMsg));
          }
          const success = data.statusCode >= 200 && data.statusCode < 300;
          // An error envelope is a failure whatever its status code, and is never resolved
          if (!success || this.isErrorEnvelope(data.body)) {
            const businessError =
              opts.allowBusinessErrors && (success || data.statusCode === 400)
                ? this.getBusinessError(data.body)
                : undefined;
            if (businessError) {
              return reject(businessError);
            }
            // The upstream body is not logged nor returned: it can quote the request, addresses included
            logger.warn(`Moonpay Swap request failed with status code ${data.statusCode}: ${logURL}`);
            return reject(new ClientError(opts.failedMsg));
          }
          if (!data.body) {
            return reject(new ClientError(opts.emptyMsg));
          }
          return resolve(data.body);
        }
      });
    });
  }

  moonpaySwapGetChainList(req): Promise<any> {
    let keys;
    try {
      keys = this.moonpaySwapGetKeys(req);
    } catch (err) {
      return Promise.reject(err);
    }

    return this.moonpaySwapRequest('get', keys, '/getChainList', {
      failedMsg: 'Failed to get Moonpay Swap supported chains',
      emptyMsg: 'Moonpay Swap did not return supported chains'
    });
  }

  moonpaySwapGetTokenList(req): Promise<any> {
    let keys;
    try {
      keys = this.moonpaySwapGetKeys(req);
    } catch (err) {
      return Promise.reject(err);
    }

    const qs = this.getQueryString(req.body, ['chainId']);
    return this.moonpaySwapRequest('get', keys, '/getTokenList' + (qs ? `?${qs}` : ''), {
      failedMsg: 'Failed to get Moonpay Swap supported tokens',
      emptyMsg: 'Moonpay Swap did not return supported tokens'
    });
  }

  moonpaySwapGetPaths(req): Promise<any> {
    let keys;
    try {
      keys = this.moonpaySwapGetKeys(req);
    } catch (err) {
      return Promise.reject(err);
    }

    if (!checkRequired(req.body, ['srcChainId', 'srcToken'])) {
      return Promise.reject(new ClientError("Moonpay Swap's request missing arguments"));
    }

    const qs = this.getQueryString(req.body, ['srcChainId', 'srcToken', 'dstChainId', 'dstToken']);
    return this.moonpaySwapRequest('get', keys, `/getPaths?${qs}`, {
      failedMsg: 'Failed to get Moonpay Swap paths',
      emptyMsg: 'Moonpay Swap did not return paths'
    });
  }

  moonpaySwapGetQuote(req): Promise<any> {
    let keys;
    try {
      keys = this.moonpaySwapGetKeys(req);
    } catch (err) {
      return Promise.reject(err);
    }

    if (!checkRequired(req.body, ['srcChainId', 'srcToken', 'dstChainId', 'dstToken', 'amount', 'swapDirection'])) {
      return Promise.reject(new ClientError("Moonpay Swap's request missing arguments"));
    }
    if (!this.hasValidSwapParams(req.body)) {
      return Promise.reject(new ClientError("Moonpay Swap's request has invalid arguments"));
    }

    const qs = this.withAppFees(this.getQueryString(req.body, QUOTE_PARAMS));
    return this.moonpaySwapRequest('get', keys, `/getQuote?${qs}`, {
      failedMsg: 'Failed to get Moonpay Swap quote',
      emptyMsg: 'Moonpay Swap did not return a quote',
      allowBusinessErrors: true
    });
  }

  moonpaySwapGetAction(req): Promise<any> {
    let keys;
    try {
      keys = this.moonpaySwapGetKeys(req);
    } catch (err) {
      return Promise.reject(err);
    }

    if (
      !checkRequired(req.body, [
        'sender',
        'srcChainId',
        'srcToken',
        'dstChainId',
        'dstToken',
        'amount',
        'swapDirection',
        'slippage'
      ])
    ) {
      return Promise.reject(new ClientError("Moonpay Swap's request missing arguments"));
    }
    if (!this.hasValidSwapParams(req.body)) {
      return Promise.reject(new ClientError("Moonpay Swap's request has invalid arguments"));
    }

    req.body.actionType = 'swap-action';
    const qs = this.withAppFees(this.getQueryString(req.body, ACTION_PARAMS));
    return this.moonpaySwapRequest('get', keys, `/getAction?${qs}`, {
      failedMsg: 'Failed to get Moonpay Swap transaction',
      emptyMsg: 'Moonpay Swap did not return a transaction',
      allowBusinessErrors: true
    });
  }

  moonpaySwapGetStatus(req, walletId: string): Promise<any> {
    let keys;
    try {
      keys = this.moonpaySwapGetKeys(req);
    } catch (err) {
      return Promise.reject(err);
    }

    if (!checkRequired(req.body, ['txHash']) && !checkRequired(req.body, ['txId'])) {
      return Promise.reject(new ClientError("Moonpay Swap's request missing arguments"));
    }

    const { txId, txHash } = req.body;
    const byTxId = checkRequired(req.body, ['txId']);
    if (!this.isValidTxRef(byTxId ? txId : txHash)) {
      return Promise.reject(new ClientError("Moonpay Swap's request has invalid arguments"));
    }

    const ref = byTxId ? { txId } : { txHash, chainId: req.body.chainId };
    return this.getOwnedStatus(keys, walletId, ref, 'Failed to get Moonpay Swap status').then(status => {
      if (typeof status?.status !== 'string') {
        throw new ClientError('Moonpay Swap did not return a status');
      }

      const result = {};
      for (const field of STATUS_FIELDS) {
        if (status[field] !== undefined) result[field] = status[field];
      }
      return result;
    });
  }

  moonpaySwapRegisterTxs(req, walletId: string): Promise<any> {
    let keys;
    try {
      keys = this.moonpaySwapGetKeys(req);
    } catch (err) {
      return Promise.reject(err);
    }

    if (!checkRequired(req.body, ['txId', 'txHash'])) {
      return Promise.reject(new ClientError("Moonpay Swap's request missing arguments"));
    }

    if (!this.isValidTxRef(req.body.txId) || !this.isValidTxRef(req.body.txHash)) {
      return Promise.reject(new ClientError("Moonpay Swap's request has invalid arguments"));
    }

    const failedMsg = 'Failed to register Moonpay Swap transaction';
    // Only a wallet of the swap can attach a transaction to it, so the swap is looked up first
    return this.getOwnedStatus(keys, walletId, { txId: req.body.txId }, failedMsg).then(() => {
      return this.moonpaySwapRequest('post', keys, '/registerTxs', {
        body: [{ txId: req.body.txId, txHash: req.body.txHash }],
        failedMsg,
        emptyMsg: 'Moonpay Swap did not return a registration result'
      });
    }).then(result => {
      // swaps.xyz answers 200 with a per-transaction result, so a rejected registration is not an HTTP error
      if (!Array.isArray(result) || result.some(r => !r?.success)) {
        logger.warn(`Moonpay Swap registration was not accepted: ${JSON.stringify(result)}`);
        throw new ClientError(failedMsg);
      }
      return result;
    });
  }
}
