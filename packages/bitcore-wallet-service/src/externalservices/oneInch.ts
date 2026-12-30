import {
  Constants as ConstantsCWC,
} from '@bitpay-labs/crypto-wallet-core';
import * as request from 'request';
import config from '../config';
import { Defaults } from '../lib/common/defaults';
import { ClientError } from '../lib/errors/clienterror';
import logger from '../lib/logger';
import { checkRequired } from '../lib/server';
import { Storage } from '../lib/storage';
import { redactUrl } from './utils/redact';
import { queryParam } from './utils/urlsafety';

export class OneInchService {
  request: any = request;
  storage: Storage;

  constructor(storage) {
    this.storage = storage;
  }

  private oneInchGetCredentials() {
    if (!config.oneInch) throw new Error('1Inch missing credentials');

    const credentials = {
      API: config.oneInch.api,
      API_KEY: config.oneInch.apiKey,
      referrerAddress: config.oneInch.referrerAddress,
      referrerFee: config.oneInch.referrerFee
    };

    return credentials;
  }

  oneInchGetReferrerFee(_req): Promise<any> {
    return new Promise((resolve) => {
      const credentials = this.oneInchGetCredentials();

      const referrerFee: number = credentials.referrerFee;

      resolve({ referrerFee });
    });
  }

  oneInchGetSwap(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const credentials = this.oneInchGetCredentials();

      if (
        !checkRequired(req.body, [
          'fromTokenAddress',
          'toTokenAddress',
          'amount',
          'fromAddress',
          'slippage',
          'destReceiver'
        ])
      ) {
        return reject(new ClientError('oneInchGetSwap request missing arguments'));
      }

      const headers = {
        'Content-Type': 'application/json'
      };

      const qs: string[] = [];
      qs.push(queryParam('fromTokenAddress', req.body.fromTokenAddress));
      qs.push(queryParam('toTokenAddress', req.body.toTokenAddress));
      qs.push(queryParam('amount', req.body.amount));
      qs.push(queryParam('fromAddress', req.body.fromAddress));
      qs.push(queryParam('slippage', req.body.slippage));
      qs.push(queryParam('destReceiver', req.body.destReceiver));

      if (credentials.referrerFee) qs.push('fee=' + credentials.referrerFee);
      if (credentials.referrerAddress) qs.push('referrerAddress=' + credentials.referrerAddress);

      const chainNetwork: string = req.params?.['chain']
        ? `${req.params['chain'].toUpperCase()}_mainnet`
        : 'ETH_mainnet';
      const chainId: number = ConstantsCWC.EVM_CHAIN_NETWORK_TO_CHAIN_ID[chainNetwork];

      const URL: string = `${credentials.API}/swap/v5.2/${chainId}/swap/?${qs.join('&')}`;

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`1Inch request failed with error (${redactUrl(URL)}): ${redactUrl(err.stack || err)}`);
            return reject(new ClientError('Failed to get 1Inch swap data'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`1Inch request failed with status code ${data.statusCode}: ${redactUrl(URL)}`);
            }
            if (!data.body) {
              return reject(new ClientError('1Inch did not return swap data'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  oneInchGetTokens(req): Promise<any> {
    return new Promise((resolve, reject) => {

      const credentials = this.oneInchGetCredentials();
      const chain = req.params?.['chain'] || 'eth';
      const cacheKey = `oneInchTokens:${chain}`;

      this.storage.checkAndUseGlobalCache(cacheKey, Defaults.ONE_INCH_CACHE_DURATION, (err, values, oldvalues) => {
        if (err) logger.warn('Could not get stored tokens list', err);
        if (values) return resolve(values);

        const headers = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: 'Bearer ' + credentials.API_KEY,
        };

        const chainIdMap = {
          eth: 1,
          matic: 137,
          pol: 137,
          arb: 42161,
          base: 8453,
          op: 10,
          sol: 501
        };

        const chainId = chainIdMap[chain];

        const URL: string = `${credentials.API}/swap/v5.2/${chainId}/tokens`;
        // Latest endpoint. Wait for KYB `${credentials.API}/token/v1.2/${chainId}?provider=1inch&country=US/tokens`;

        this.request.get(
          URL,
          {
            headers,
            json: true
          },
          (err, data) => {
            const tokens = data?.body?.tokens;
            if (err) {
              logger.error('An error occured while retrieving 1Inch token list: %o', err);
              if (oldvalues) {
                logger.warn('Using old cached values');
                return resolve(oldvalues);
              }
              return reject(new ClientError('Failed to get 1Inch token list'));
            } else if (data?.statusCode === 429 && oldvalues) {
              // oneinch rate limit
              return resolve(oldvalues);
            } else {
              if (!tokens) {
                if (oldvalues) {
                  logger.warn('No token list available... using old cached values');
                  return resolve(oldvalues);
                }
                return reject(new Error('Could not get 1Inch tokens list'));
              }
              this.storage.storeGlobalCache(cacheKey, tokens, err => {
                if (err) {
                  logger.warn('Could not store tokens list');
                }
                return resolve(tokens);
              });
            }
          }
        );
      });
    });
  }
}