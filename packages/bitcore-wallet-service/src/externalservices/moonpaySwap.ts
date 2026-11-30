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

  // amount is in base units and slippage in basis points
  private hasValidSwapParams(body): boolean {
    if (!/^[1-9]\d*$/.test(String(body.amount))) return false;
    if (!SWAP_DIRECTIONS.includes(body.swapDirection)) return false;
    if (body.slippage !== undefined && !/^\d+$/.test(String(body.slippage))) return false;
    if (body.slippage !== undefined && Number(body.slippage) > 10000) return false;
    return true;
  }

  // txId and txHash are looked up in storage, so they can't be anything but a plain string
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

  private isSwapOwner(walletId: string, txId: string): Promise<boolean> {
    if (!walletId || !this.isValidTxRef(txId)) return Promise.resolve(false);
    return this.storage.fetchMoonpaySwap({ walletId, txId }).then(swap => !!swap);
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

    const qs = this.getQueryString(req.body, QUOTE_PARAMS);
    return this.moonpaySwapRequest('get', keys, `/getQuote?${qs}`, {
      failedMsg: 'Failed to get Moonpay Swap quote',
      emptyMsg: 'Moonpay Swap did not return a quote',
      allowBusinessErrors: true
    });
  }

  moonpaySwapGetAction(req, walletId: string): Promise<any> {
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

    const failedMsg = 'Failed to get Moonpay Swap transaction';
    if (!walletId) {
      return Promise.reject(new ClientError(failedMsg));
    }

    req.body.actionType = 'swap-action';
    const qs = this.getQueryString(req.body, ACTION_PARAMS);
    return this.moonpaySwapRequest('get', keys, `/getAction?${qs}`, {
      failedMsg,
      emptyMsg: 'Moonpay Swap did not return a transaction',
      allowBusinessErrors: true
    }).then(async action => {
      // The status and the registration of a swap are only served to the wallet that got it here
      if (!this.isValidTxRef(action?.txId)) {
        logger.warn('Moonpay Swap did not return a valid txId for the transaction');
        throw new ClientError(failedMsg);
      }
      try {
        await this.storage.storeMoonpaySwap({ walletId, txId: action.txId });
      } catch (err) {
        // Without the record the wallet could sign a swap it can't track afterwards
        logger.error(`Moonpay Swap could not be associated with the wallet: ${err?.message || err}`);
        throw new ClientError(failedMsg);
      }
      return action;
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

    // A swap that belongs to another wallet fails like a swap that doesn't exist
    const failedMsg = 'Failed to get Moonpay Swap status';
    const emptyMsg = 'Moonpay Swap did not return a status';
    return (async () => {
      // The txId is checked before asking, and it is the only reference sent when present.
      // A hash can only be resolved upstream, so its swap is checked before answering
      if (byTxId && !(await this.isSwapOwner(walletId, txId))) {
        throw new ClientError(failedMsg);
      }

      const qs = this.getQueryString(req.body, byTxId ? ['txId'] : ['txHash', 'chainId']);
      const status = await this.moonpaySwapRequest('get', keys, `/getStatus?${qs}`, { failedMsg, emptyMsg });

      const isOwner = byTxId
        ? status?.txId === undefined || status?.txId === null || status.txId === txId
        : await this.isSwapOwner(walletId, status?.txId);
      if (!isOwner) {
        throw new ClientError(failedMsg);
      }
      if (typeof status?.status !== 'string') {
        throw new ClientError(emptyMsg);
      }

      const result = {};
      for (const field of STATUS_FIELDS) {
        if (status[field] !== undefined) result[field] = status[field];
      }
      return result;
    })();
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
    return this.isSwapOwner(walletId, req.body.txId).then(isOwner => {
      // Only the wallet that got the swap from getAction can attach a transaction to it
      if (!isOwner) {
        throw new ClientError(failedMsg);
      }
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
