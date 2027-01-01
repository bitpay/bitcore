import * as crypto from 'crypto';
import * as _ from 'lodash';
import * as request from 'request';
import config from '../config';
import { ClientError } from '../lib/errors/clienterror';
import logger from '../lib/logger';
import { OnrampWebhookEvent } from '../lib/model/onrampWebhookEvent';
import { checkRequired } from '../lib/server';
import { isSafeId, isSafeRawQueryValue } from './utils/urlsafety';

const CREATE_ORDER_FIELDS = [
  'account_reference',
  'source',
  'source_amount',
  'target',
  'target_amount',
  'wallet_address',
  'wallet_address_tag',
  'blockchain',
  'payment_method_id',
  'return_url_on_success',
  'return_url_on_cancelled',
  'return_url_on_failure',
  'meta_data'
];

export class BanxaService {
  request: any = request;

  private banxaGetKeys(req) {
    if (!config.banxa) throw new Error('Banxa missing credentials');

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
    } = {
      API: config.banxa[env].api,
      API_KEY: config.banxa[env].apiKey,
      SECRET_KEY: config.banxa[env].secretKey
    };

    return keys;
  }

  private getBanxaSignature(method: 'get' | 'post', endpoint: string, apiKey: string, secret: string, body?: string) {
    let signature;
    const nonce = Date.now().toString();

    switch (method) {
      case 'get':
        signature = 'GET' + '\n' + `/api${endpoint}` + '\n' + nonce;
        break;
      case 'post':
        const stringifiedBody = body ? JSON.stringify(_.cloneDeep(body)) : '';
        signature = 'POST' + '\n' + `/api${endpoint}` + '\n' + nonce + '\n' + stringifiedBody;
        break;
      default:
        signature = undefined;
        break;
    }

    const localSignature = crypto.createHmac('sha256', secret).update(signature).digest('hex');
    const auth = `${apiKey}:${localSignature}:${nonce}`;
    return auth;
  }

  banxaGetCoins(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.banxaGetKeys(req);
      const API = keys.API;
      const API_KEY = keys.API_KEY;
      const SECRET_KEY = keys.SECRET_KEY;

      if (!checkRequired(req.body, ['orderType'])) {
        return reject(new ClientError("Banxa's request missing arguments"));
      }
      if (!['buy', 'sell'].includes(req.body.orderType)) {
        return reject(new ClientError("Banxa's 'orderType' property must be 'sell' or 'buy'"));
      }

      const UriPath = `/coins/${req.body.orderType}`;
      const URL: string = API + UriPath;
      const auth = this.getBanxaSignature('get', UriPath, API_KEY, SECRET_KEY);

      const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${auth}`
      };

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Banxa request failed with error (${URL}): ${err.stack || err}`);
            return reject(new ClientError('Failed to fetch Banxa coins'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Banxa request failed with status code ${data.statusCode}: ${URL}`);
            }
            if (!data.body) {
              return reject(new ClientError('Banxa did not return coins'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  banxaGetPaymentMethods(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.banxaGetKeys(req);
      const API = keys.API;
      const API_KEY = keys.API_KEY;
      const SECRET_KEY = keys.SECRET_KEY;

      // Banxa signs the path and query as sent, so values are validated, not encoded
      const invalidParam = ['source', 'target'].find(p => req.body[p] && !isSafeRawQueryValue(req.body[p]));
      if (invalidParam) {
        return reject(new ClientError(`Banxa's '${invalidParam}' property is invalid`));
      }

      const qs: string[] = [];
      if (req.body.source) qs.push('source=' + req.body.source);
      if (req.body.target) qs.push('target=' + req.body.target);

      const UriPath = `/payment-methods${qs.length > 0 ? '?' + qs.join('&') : ''}`;
      const URL: string = API + UriPath;
      const auth = this.getBanxaSignature('get', UriPath, API_KEY, SECRET_KEY);

      const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${auth}`
      };

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Banxa request failed with error (${URL}): ${err.stack || err}`);
            return reject(new ClientError('Failed to fetch Banxa payment methods'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Banxa request failed with status code ${data.statusCode}: ${URL}`);
            }
            if (!data.body) {
              return reject(new ClientError('Banxa did not return payment methods'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  banxaGetQuote(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.banxaGetKeys(req);
      const API = keys.API;
      const API_KEY = keys.API_KEY;
      const SECRET_KEY = keys.SECRET_KEY;

      if (!checkRequired(req.body, ['source', 'target'])) {
        return reject(new ClientError("Banxa's request missing arguments"));
      }

      // Banxa signs the path and query as sent, so values are validated, not encoded
      const invalidParam = ['source', 'target', 'source_amount', 'target_amount', 'payment_method_id', 'account_reference', 'blockchain']
        .find(p => (p === 'source' || p === 'target' || req.body[p]) && !isSafeRawQueryValue(req.body[p]));
      if (invalidParam) {
        return reject(new ClientError(`Banxa's '${invalidParam}' property is invalid`));
      }

      const qs: string[] = [];
      qs.push('source=' + req.body.source);
      qs.push('target=' + req.body.target);

      if (req.body.source_amount) qs.push('source_amount=' + req.body.source_amount);
      if (req.body.target_amount) qs.push('target_amount=' + req.body.target_amount);
      if (req.body.payment_method_id) qs.push('payment_method_id=' + req.body.payment_method_id);
      if (req.body.account_reference) qs.push('account_reference=' + req.body.account_reference);
      if (req.body.blockchain) qs.push('blockchain=' + req.body.blockchain);

      const UriPath = `/prices${qs.length > 0 ? '?' + qs.join('&') : ''}`;
      const URL: string = API + UriPath;
      const auth = this.getBanxaSignature('get', UriPath, API_KEY, SECRET_KEY);

      const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${auth}`
      };

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Banxa request failed with error (${URL}): ${err.stack || err}`);
            return reject(new ClientError('Failed to fetch Banxa quote'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Banxa request failed with status code ${data.statusCode}: ${URL}`);
            }
            if (!data.body) {
              return reject(new ClientError('Banxa did not return quote'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  banxaCreateOrder(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.banxaGetKeys(req);
      const API = keys.API;
      const API_KEY = keys.API_KEY;
      const SECRET_KEY = keys.SECRET_KEY;

      if (!checkRequired(req.body, ['account_reference', 'source', 'target', 'wallet_address', 'return_url_on_success'])) {
        return reject(new ClientError("Banxa's request missing arguments"));
      }

      if (!req.body.payment_method || req.body.payment_method === 'other') {
        // Workaround to allow older versions of the app to freely choose the payment method on the checkout page when they select "other".
        delete req.body.payment_method_id;
      }
      delete req.body.payment_method;

      // Banxa's webhook payload doesn't carry any partner-supplied user identifier
      // `meta_data` is a free-form string Banxa echoes back (as `metadata`) on the
      // webhook
      if (req.body.userId && !req.body.meta_data) {
        req.body.meta_data = req.body.userId;
      }
      delete req.body.userId;

      const body: any = _.pick(req.body, CREATE_ORDER_FIELDS);

      const UriPath = '/orders';
      const URL: string = API + UriPath;
      const auth = this.getBanxaSignature('post', UriPath, API_KEY, SECRET_KEY, body);

      const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${auth}`
      };

      this.request.post(
        URL,
        {
          headers,
          body,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Banxa request failed with error (${URL}): ${err.stack || err}`);
            return reject(new ClientError('Failed to create Banxa order'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Banxa request failed with status code ${data.statusCode}: ${URL}`);
            }
            if (!data.body) {
              return reject(new ClientError('Banxa did not return order'));
            }
            const order = data.body.data?.order;
            if (!order) {
              return resolve(data.body);
            }
            return resolve({ data: { order: { id: order.id, checkout_url: order.checkout_url } } });
          }
        }
      );
    });
  }

  banxaGetOrder(req): Promise<any> {
    return new Promise((resolve, reject) => {
      const keys = this.banxaGetKeys(req);
      const API = keys.API;
      const API_KEY = keys.API_KEY;
      const SECRET_KEY = keys.SECRET_KEY;

      if (!checkRequired(req.body, ['order_id'])) {
        return reject(new ClientError("Banxa's request missing arguments"));
      }

      // order_id becomes a path segment of a signed request, so it must be a plain identifier
      if (!isSafeId(req.body.order_id, 64)) {
        return reject(new ClientError("Banxa's 'order_id' property is invalid"));
      }
      if (req.body.fx_currency && (typeof req.body.fx_currency !== 'string' || !/^[A-Za-z]{3}$/.test(req.body.fx_currency))) {
        return reject(new ClientError("Banxa's 'fx_currency' property is invalid"));
      }

      const qs: string[] = [];
      if (req.body.fx_currency) qs.push('fx_currency=' + encodeURIComponent(req.body.fx_currency));

      const UriPath = `/orders/${encodeURIComponent(req.body.order_id)}${qs.length > 0 ? '?' + qs.join('&') : ''}`;
      const URL: string = API + UriPath;
      const auth = this.getBanxaSignature('get', UriPath, API_KEY, SECRET_KEY);

      const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${auth}`
      };

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            logger.error(`Banxa request failed with error (${URL}): ${err.stack || err}`);
            return reject(new ClientError('Failed to get Banxa order'));
          } else {
            const success = data.statusCode >= 200 && data.statusCode < 300;
            if (!success) {
              logger.warn(`Banxa request failed with status code ${data.statusCode}: ${URL}`);
            }
            if (!data.body) {
              return reject(new ClientError('Banxa did not return order'));
            }
            return resolve(data.body);
          }
        }
      );
    });
  }

  /**
   * Handles incoming Banxa webhook events.
   * Banxa signs each webhook with HMAC-SHA256. Header format:
   *   Authorization: Bearer {API_KEY}:{SIGNATURE}:{NONCE}
   * Signature is computed over: POST\n{WEBHOOK_PATH}\n{NONCE}\n{RAW_BODY}
   * https://docs.banxa.com/products/hosted-checkout/docs/transaction-lifecycle/webhooks
   *
   * WEBHOOK_PATH is the full URI path Banxa called, which defaults to the path
   * this request was received on (base path included, e.g.
   * /bws/api/v1/service/banxa/webhook). If a proxy rewrites the path, set
   * config.banxa[env].webhookPath to the path registered in the Banxa dashboard.
   *
   * The environment is determined by which configured key verifies the signature
   * (separate URLs/keys per env in the dashboard), not by the request.
   */
  handleWebhook(req): { event: OnrampWebhookEvent } {
    if (!config.banxa) throw new Error('Banxa missing credentials');

    const requestPath = `${req.baseUrl || ''}${req.path || ''}`;
    const secretKeys: { key: string; env: string; webhookPath: string }[] = [
      { key: (config.banxa.production as any)?.webhookSecretKey || config.banxa.production?.secretKey, env: 'production', webhookPath: (config.banxa.production as any)?.webhookPath || requestPath },
      { key: (config.banxa.sandbox as any)?.webhookSecretKey || config.banxa.sandbox?.secretKey, env: 'sandbox', webhookPath: (config.banxa.sandbox as any)?.webhookPath || requestPath }
    ].filter(k => !!k.key);
    if (!secretKeys.length) {
      throw new Error('Banxa webhook secret not configured');
    }

    const authHeader = req.headers['authorization'] as string;
    if (!authHeader) {
      throw new Error('Banxa webhook missing Authorization header');
    }
    let env: string;
    try {
      // Strip 'Bearer ' prefix
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;
      const parts = token.split(':');
      if (parts.length !== 3) throw new Error('Invalid Banxa Authorization header format');
      const [, receivedSig, nonce] = parts;
      const rawBody: string = (req as any).rawBody ?? JSON.stringify(req.body);
      const given = Buffer.from(receivedSig, 'hex');
      const matched = secretKeys.find(({ key, webhookPath }) => {
        const signingString = `POST\n${webhookPath}\n${nonce}\n${rawBody}`;
        const expected = crypto.createHmac('sha256', key).update(signingString).digest();
        return expected.length === given.length && crypto.timingSafeEqual(expected, given);
      });
      if (!matched) {
        throw new Error('Banxa webhook signature mismatch');
      }
      env = matched.env;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err);
      logger.warn('Banxa webhook signature error: %s', errMsg);
      throw new Error('Banxa webhook signature verification failed');
    }

    const body = req.body || {};

    const event = OnrampWebhookEvent.create({
      partner: 'banxa',
      externalId: body.order_id,
      status: body.status || '',
      eventName: body.status,
      createdAt: body.created_at,
      // Banxa docs recommend order_id + status as the dedup key; updated_at is
      // also used here for out-of-order detection.
      updatedAt: body.updated_at,
      deliveryVersion: body.updated_at,
      fiatAmount: body.fiat_amount != null ? Number(body.fiat_amount) : undefined,
      fiatCurrency: body.fiat_currency,
      cryptoAmount: body.crypto_amount != null ? Number(body.crypto_amount) : undefined,
      cryptoCurrency: body.crypto_coin,
      paymentMethod: body.payment_method,
      // `metadata` is what we ask Banxa to echo back for the meta_data sent at
      // order creation (see banxaCreateOrder).
      userId: typeof body.metadata === 'string' ? body.metadata : undefined,
      rawPayload: body,
      env
    });

    return { event };
  }
}