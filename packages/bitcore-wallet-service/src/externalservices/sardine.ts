import * as crypto from 'crypto';
import * as request from 'request';
import config from '../config';
import { ClientError } from '../lib/errors/clienterror';
import logger from '../lib/logger';
import { OnrampWebhookEvent } from '../lib/model/onrampWebhookEvent';
import { checkRequired } from '../lib/server';
import { redactUrl } from './utils/redact';
import { isSafeId, queryParam } from './utils/urlsafety';

export class SardineService {
  request: any = request;

  private sardineGetKeys(req) {
    if (!config.sardine) throw new Error('Sardine missing credentials');

    let env: 'sandbox' | 'production' | 'sandboxWeb' | 'productionWeb';
    env = req.body.env === 'production' ? 'production' : 'sandbox';
    if (req.body.context === 'web') {
      env += 'Web';
    }
    delete req.body.env;
    delete req.body.context;

    const keys: {
      API: string;
      SECRET_KEY: string;
      CLIENT_ID: string;
    } = {
      API: config.sardine[env].api,
      SECRET_KEY: config.sardine[env].secretKey,
      CLIENT_ID: config.sardine[env].clientId,
    };

    return keys;
  }

  sardineGetQuote(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.sardineGetKeys(req);
      const API = keys.API;
      const CLIENT_ID = keys.CLIENT_ID;
      const SECRET_KEY = keys.SECRET_KEY;

      if (!checkRequired(req.body, ['asset_type', 'network', 'total'])) {
        return reject(new ClientError("Sardine's request missing arguments"));
      }

      const secret = `${CLIENT_ID}:${SECRET_KEY}`;
      const secretBase64 = Buffer.from(secret).toString('base64');

      const headers = {
        Accept: 'application/json',
        Authorization: `Basic ${secretBase64}`,
      };

      const qs: string[] = [];
      qs.push(queryParam('asset_type', req.body.asset_type));
      qs.push(queryParam('network', req.body.network));
      qs.push(queryParam('total', req.body.total));

      if (req.body.currency) qs.push(queryParam('currency', req.body.currency));
      if (req.body.paymentType) qs.push(queryParam('paymentType', req.body.paymentType));
      if (req.body.quote_type) qs.push(queryParam('quote_type', req.body.quote_type));

      const URL: string = API + `/v1/quotes?${qs.join('&')}`;

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Sardine request failed with error (${redactUrl(URL)}): ${redactUrl(err.stack || err)}`);
            return reject(new ClientError('Failed to get Sardine quote'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Sardine request failed with status code ${data.statusCode}: ${redactUrl(URL)}`);
            }
            if (!data.body) {
              return reject(new ClientError('Sardine did not return a quote'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  sardineGetCurrencyLimits(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.sardineGetKeys(req);
      const API = keys.API;
      const CLIENT_ID = keys.CLIENT_ID;
      const SECRET_KEY = keys.SECRET_KEY;

      const secret = `${CLIENT_ID}:${SECRET_KEY}`;
      const secretBase64 = Buffer.from(secret).toString('base64');

      const headers = {
        Accept: 'application/json',
        Authorization: `Basic ${secretBase64}`,
      };

      const URL: string = API + '/v1/fiat-currencies';

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Sardine request failed with error (${redactUrl(URL)}): ${redactUrl(err.stack || err)}`);
            return reject(new ClientError('Failed to get Sardine currency limits'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Sardine request failed with status code ${data.statusCode}: ${redactUrl(URL)}`);
            }
            if (!data.body) {
              return reject(new ClientError('Sardine did not return currency limits'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  sardineGetToken(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.sardineGetKeys(req);
      const API = keys.API;
      const CLIENT_ID = keys.CLIENT_ID;
      const SECRET_KEY = keys.SECRET_KEY;

      if (!checkRequired(req.body, ['referenceId', 'externalUserId', 'customerId'])) {
        return reject(new ClientError("Sardine's request missing arguments"));
      }

      const secret = `${CLIENT_ID}:${SECRET_KEY}`;
      const secretBase64 = Buffer.from(secret).toString('base64');

      const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Basic ${secretBase64}`,
      };

      const URL: string = API + '/v1/auth/client-tokens';

      this.request.post(
        URL,
        {
          headers,
          body: req.body,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Sardine request failed with error (${redactUrl(URL)}): ${redactUrl(err.stack || err)}`);
            return reject(new ClientError('Failed to get Sardine token'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Sardine request failed with status code ${data.statusCode}: ${redactUrl(URL)}`);
            }
            if (!data.body) {
              return reject(new ClientError('Sardine did not return a token'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  sardineGetSupportedTokens(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.sardineGetKeys(req);
      const API = keys.API;
      const CLIENT_ID = keys.CLIENT_ID;
      const SECRET_KEY = keys.SECRET_KEY;

      const secret = `${CLIENT_ID}:${SECRET_KEY}`;
      const secretBase64 = Buffer.from(secret).toString('base64');

      const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Basic ${secretBase64}`,
      };

      const URL: string = API + '/v1/supported-tokens';

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Sardine request failed with error (${redactUrl(URL)}): ${redactUrl(err.stack || err)}`);
            return reject(new ClientError('Failed to get Sardine supported tokens'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Sardine request failed with status code ${data.statusCode}: ${redactUrl(URL)}`);
            }
            if (!data.body) {
              return reject(new ClientError('Sardine did not return supported tokens'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  sardineGetOrdersDetails(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.sardineGetKeys(req);
      const API = keys.API;
      const CLIENT_ID = keys.CLIENT_ID;
      const SECRET_KEY = keys.SECRET_KEY;

      if (!checkRequired(req.body, ['orderId']) && !checkRequired(req.body, ['externalUserId']) && !checkRequired(req.body, ['referenceId'])) {
        return reject(new ClientError("Sardine's request missing arguments"));
      }

      const secret = `${CLIENT_ID}:${SECRET_KEY}`;
      const secretBase64 = Buffer.from(secret).toString('base64');

      const headers = {
        Accept: 'application/json',
        Authorization: `Basic ${secretBase64}`,
      };

      const qs: string[] = [];
      let URL: string = '';

      if (req.body.orderId) {
        if (!isSafeId(req.body.orderId)) {
          return reject(new ClientError("Sardine's 'orderId' property is invalid"));
        }
        URL = API + `/v1/orders/${req.body.orderId}`;
      } else if (req.body.externalUserId || req.body.referenceId) {
        if (req.body.externalUserId) qs.push(queryParam('externalUserId', req.body.externalUserId));
        if (req.body.referenceId) qs.push(queryParam('referenceId', req.body.referenceId));
        if (req.body.startDate) qs.push(queryParam('startDate', req.body.startDate));
        if (req.body.endDate) qs.push(queryParam('endDate', req.body.endDate));
        if (req.body.limit) qs.push(queryParam('limit', req.body.limit));

        URL = API + `/v1/orders?${qs.join('&')}`;
      }

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Sardine request failed with error (${redactUrl(URL)}): ${redactUrl(err.stack || err)}`);
            return reject(new ClientError('Failed to get Sardine order details'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Sardine request failed with status code ${data.statusCode}: ${redactUrl(URL)}`);
            }
            if (!data.body) {
              return reject(new ClientError('Sardine did not return order details'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  /**
   * Handles incoming Sardine webhook events.
   * Docs: https://docs.payments.sardine.ai/integration_guides/onofframps/webhooks.
   * TODO: Confirm the exact scheme with
   * Sardine before relying on it.
   *
   * Payload contains order status updates (draft, expired, declined, processing,
   * processed, complete).
   */
  handleWebhook(req): { event: OnrampWebhookEvent } {
    if (!config.sardine) throw new Error('Sardine missing credentials');

    const webhookSecrets: { key: string; env: string }[] = [
      { key: (config.sardine.production as any)?.webhookSecret, env: 'production' },
      { key: (config.sardine.sandbox as any)?.webhookSecret, env: 'sandbox' }
    ].filter(k => !!k.key);
    if (!webhookSecrets.length) {
      throw new Error('Sardine webhook secret not configured');
    }

    const sigHeader = req.headers['x-sardine-signature'] as string | undefined;
    if (!sigHeader) {
      throw new Error('Sardine webhook missing X-Sardine-Signature header');
    }
    let env: string;
    try {
      const rawBody: string = (req as any).rawBody ?? JSON.stringify(req.body);
      const given = Buffer.from(sigHeader, 'hex');
      const matched = webhookSecrets.find(({ key }) => {
        const expected = crypto.createHmac('sha256', key).update(rawBody).digest();
        return expected.length === given.length && crypto.timingSafeEqual(expected, given);
      });
      if (!matched) {
        throw new Error('Sardine webhook signature mismatch');
      }
      env = matched.env;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err);
      logger.warn('Sardine webhook signature error: %s', errMsg);
      throw new Error('Sardine webhook signature verification failed');
    }

    const body = req.body || {};
    // Sardine order payload fields, per the documented Order object shape
    // (GET /v1/orders/{orderId} response, see api_reference/onramp):
    const order = body.order || body;

    const event = OnrampWebhookEvent.create({
      partner: 'sardine',
      externalId: order.id || order.orderId,
      status: order.status || body.eventType || '',
      eventName: body.eventType || order.status,
      createdAt: order.createdAt,
      fiatAmount: order.total != null ? Number(order.total) : undefined,
      fiatCurrency: order.fiatCurrency,
      cryptoCurrency: order.assetType || order.cryptoCurrency,
      userId: order.userId || order.externalUserId,
      rawPayload: body,
      env
    });

    return { event };
  }
}