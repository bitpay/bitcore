import * as request from 'request';
import config from '../config';
import { ClientError } from '../lib/errors/clienterror';
import logger from '../lib/logger';
import { checkRequired } from '../lib/server';
import { redactUrl } from './utils/redact';
import { queryParam } from './utils/urlsafety';

export class ThorswapService {
  request: any = request;

  private thorswapGetKeys(req) {
    if (!config.thorswap) throw new Error('Thorswap missing credentials');

    let env: 'sandbox' | 'production' | 'sandboxWeb' | 'productionWeb';
    env = req.body.env === 'production' ? 'production' : 'sandbox';
    if (req.body.context === 'web') {
      env += 'Web';
    }

    delete req.body.env;
    delete req.body.context;

    const keys: {
      API: string;
      API_KEY: string;
      SECRET_KEY: string;
      REFERER: string;
    } = {
      API: config.thorswap[env].api,
      API_KEY: config.thorswap[env].apiKey,
      SECRET_KEY: config.thorswap[env].secretKey,
      REFERER: config.thorswap[env].referer
    };

    return keys;
  }

  thorswapGetSupportedChains(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.thorswapGetKeys(req);
      const API = keys.API;
      const REFERER = keys.REFERER;
      const API_KEY = keys.API_KEY;

      const headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Referer': REFERER,
        'x-api-key': API_KEY
      };

      const uriPath: string = '/tokenlist/utils/chains' + (req?.body?.includeDetails ? '/details' : '');
      const URL: string = API + uriPath;

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Thorswap request failed with error (${redactUrl(URL)}): ${redactUrl(err.stack || err)}`);
            return reject(new ClientError('Failed to get Thorswap supported chains'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Thorswap request failed with status code ${data.statusCode}: ${redactUrl(URL)}`);
            }
            if (!data.body) {
              return reject(new ClientError('Thorswap did not return supported chains'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  thorswapGetCryptoCurrencies(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.thorswapGetKeys(req);
      const API = keys.API;
      const REFERER = keys.REFERER;
      const API_KEY = keys.API_KEY;

      const headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Referer': REFERER,
        'x-api-key': API_KEY
      };

      const qs: string[] = [];
      qs.push(queryParam('categories', req?.body?.categories ?? 'all'));

      const uriPath: string = '/tokenlist/utils/currencies' + (req?.body?.includeDetails ? '/details' : '');
      const URL: string = API + `${uriPath}?${qs.join('&')}`;

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Thorswap request failed with error (${redactUrl(URL)}): ${redactUrl(err.stack || err)}`);
            return reject(new ClientError('Failed to get Thorswap supported currencies'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Thorswap request failed with status code ${data.statusCode}: ${redactUrl(URL)}`);
            }
            if (!data.body) {
              return reject(new ClientError('Thorswap did not return supported currencies'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  thorswapGetSwapQuote(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.thorswapGetKeys(req);
      const API = keys.API;
      const REFERER = keys.REFERER;
      const API_KEY = keys.API_KEY;

      const headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Referer': REFERER,
        'x-api-key': API_KEY
      };

      const qs: string[] = [];
      if (!checkRequired(req.body, ['sellAsset', 'buyAsset', 'sellAmount'])) {
        return reject(new ClientError("Thorswap's request missing arguments"));
      }
      qs.push(queryParam('sellAsset', req.body.sellAsset));
      qs.push(queryParam('buyAsset', req.body.buyAsset));
      qs.push(queryParam('sellAmount', req.body.sellAmount));
      if (req.body.senderAddress) qs.push(queryParam('senderAddress', req.body.senderAddress));
      if (req.body.recipientAddress) qs.push(queryParam('recipientAddress', req.body.recipientAddress));
      if (req.body.slippage) qs.push(queryParam('slippage', req.body.slippage));
      if (req.body.limit) qs.push(queryParam('limit', req.body.limit));
      if (req.body.providers) qs.push(queryParam('providers', req.body.providers));
      if (req.body.subProviders) qs.push(queryParam('subProviders', req.body.subProviders));
      if (req.body.preferredProvider) qs.push(queryParam('preferredProvider', req.body.preferredProvider));
      if (req.body.affiliateAddress) qs.push(queryParam('affiliateAddress', req.body.affiliateAddress));
      if (req.body.affiliateBasisPoints) qs.push(queryParam('affiliateBasisPoints', req.body.affiliateBasisPoints));
      if (req.body.isAffiliateFeeFlat) qs.push(queryParam('isAffiliateFeeFlat', req.body.isAffiliateFeeFlat));
      if (req.body.allowSmartContractRecipient) qs.push(queryParam('allowSmartContractRecipient', req.body.allowSmartContractRecipient));

      const URL: string = API + `/aggregator/tokens/quote?${qs.join('&')}`;

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Thorswap request failed with error (${redactUrl(URL)}): ${redactUrl(err.stack || err)}`);
            return reject(new ClientError('Failed to get Thorswap swap quote'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Thorswap request failed with status code ${data.statusCode}: ${redactUrl(URL)}`);
            }
            if (!data.body) {
              return reject(new ClientError('Thorswap did not return a swap quote'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  thorswapGetSwapTx(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.thorswapGetKeys(req);
      const API = keys.API;
      const REFERER = keys.REFERER;
      const API_KEY = keys.API_KEY;

      const headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Referer': REFERER,
        'x-api-key': API_KEY
      };

      if (!checkRequired(req.body, ['hash']) && !checkRequired(req.body, ['txn'])) {
        return reject(new ClientError("Thorswap's request missing arguments"));
      }

      const URL = API + '/tracker/v2/txn';

      this.request.post(
        URL,
        // API + '/apiusage/v2/txn',
        // 'https://api.swapkit.dev/track',
        // /apiusage/v2/txn
        {
          headers,
          body: req.body,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Thorswap request failed with error (${redactUrl(URL)}): ${redactUrl(err.stack || err)}`);
            return reject(new ClientError('Failed to get Thorswap swap transaction'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Thorswap request failed with status code ${data.statusCode}: ${redactUrl(URL)}`);
            }
            if (!data.body) {
              return reject(new ClientError('Thorswap did not return a swap transaction'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }
}