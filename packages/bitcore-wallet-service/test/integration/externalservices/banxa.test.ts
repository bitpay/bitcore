'use strict';

import * as chai from 'chai';
import * as sinon from 'sinon';
import 'chai/register-should';
import * as crypto from 'crypto';
import util from 'util';
import { WalletService } from '../../../src/lib/server';
import * as TestData from '../../testdata';
import helpers from '../helpers';
import config from '../../../src/config';
import logger from '../../../src/lib/logger';

const should = chai.should();

describe('Banxa integration', () => {
  const sandbox = sinon.createSandbox();
  let server;
  let wallet;
  let fakeRequest;
  let req;
  let loggerError: sinon.SinonStub;

  before(async function() {
    await helpers.before();
  });
  
  beforeEach(async function() {
    config.banxa = {
      sandbox: {
        api: 'api1',
        apiKey: 'apiKey1',
        secretKey: 'secretKey1',
      },
      production: {
        api: 'api2',
        apiKey: 'apiKey2',
        secretKey: 'secretKey2',
      },
      sandboxWeb: {
        api: 'api3',
        apiKey: 'apiKey3',
        secretKey: 'secretKey3',
      },
      productionWeb: {
        api: 'api4',
        apiKey: 'apiKey4',
        secretKey: 'secretKey4',
      }
    };

    fakeRequest = {
      get: (_url, _opts, _cb) => { return _cb(null, { body: 'data' }); },
      post: (_url, _opts, _cb) => { return _cb(null, { body: 'data' }); },
    };

    await helpers.beforeEach();
    ({ wallet } = await helpers.createAndJoinWallet(1, 1));
    const priv = TestData.copayers[0].privKey_1H_0;
    const sig = helpers.signMessage('hello world', priv);
  
    const s = await util.promisify(WalletService.getInstanceWithAuth).call(WalletService, {
      // test assumes wallet's copayer[0] is TestData's copayer[0]
      copayerId: wallet.copayers[0].id,
      message: 'hello world',
      signature: sig,
      clientVersion: 'bwc-2.0.0',
      walletId: '123',
    });
    server = s;
    sandbox.stub(logger, 'warn');
    loggerError = sandbox.stub(logger, 'error');
  });

  afterEach(() => {
    sandbox.restore();
  });

  after(async function() {
    await helpers.after();
  });

  describe('#banxaGetPaymentMethods', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
        }
      };
      server.externalServices.banxa.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.banxa.banxaGetPaymentMethods(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.banxa.banxaGetPaymentMethods(req);
      should.exist(data);
    });

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaGetPaymentMethods(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Banxa request failed with error (');
        err.message.should.equal('Failed to fetch Banxa payment methods');
      }
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaGetPaymentMethods(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa did not return payment methods');
      }
    });

    it('should return error if banxa is commented in config', async () => {
      config.banxa = undefined;
      try {
        await server.externalServices.banxa.banxaGetPaymentMethods(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa missing credentials');
      }
    });
  });

  describe('#banxaGetCoins', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          orderType: 'buy'
        }
      };
      server.externalServices.banxa.request = fakeRequest;
    });

    it('should work properly if req is OK for buy', async () => {
      const data = await server.externalServices.banxa.banxaGetCoins(req);
      should.exist(data);
    });

    it('should work properly if req is OK for sell', async () => {
      req.body.orderType = 'sell';
      const data = await server.externalServices.banxa.banxaGetCoins(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.banxa.banxaGetCoins(req);
      should.exist(data);
    });

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaGetCoins(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Banxa request failed with error (');
        err.message.should.equal('Failed to fetch Banxa coins');
      };
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaGetCoins(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa did not return coins');
      };
    });

    it('should return error if orderType is not buy or sell', async () => {
      req.body.orderType = 'wrongOrderType';
      try {
        await server.externalServices.banxa.banxaGetCoins(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa\'s \'orderType\' property must be \'sell\' or \'buy\'');
      }
    });

    it('should return error if orderType is not present', async () => {
      delete req.body.orderType;
      try {
        await server.externalServices.banxa.banxaGetCoins(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa\'s request missing arguments');
      }
    });

    it('should return error if banxa is commented in config', async () => {
      config.banxa = undefined;
      try {
        await server.externalServices.banxa.banxaGetCoins(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa missing credentials');
      }
    });
  });

  describe('#banxaGetQuote', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          source: 'USD',
          target: 'BTC'
        }
      };
      server.externalServices.banxa.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.banxa.banxaGetQuote(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.banxa.banxaGetQuote(req);
      should.exist(data);
    });

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Banxa request failed with error (');
        err.message.should.equal('Failed to fetch Banxa quote');
      };
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa did not return quote');
      };
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.target;
      try {
        await server.externalServices.banxa.banxaGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa\'s request missing arguments');
      }
    });

    it('should return error if banxa is commented in config', async () => {
      config.banxa = undefined;

      try {
        await server.externalServices.banxa.banxaGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa missing credentials');
      }
    });
  });

  describe('#banxaCreateOrder', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          account_reference: 'account_reference1',
          source: 'USD',
          target: 'BTC',
          wallet_address: 'wallet_address1',
          return_url_on_success: 'return_url_on_success1'
        }
      };
      server.externalServices.banxa.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.banxa.banxaCreateOrder(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.banxa.banxaCreateOrder(req);
      should.exist(data);
    });

    it('should send and sign only the expected fields', async () => {
      const banxa = server.externalServices.banxa;
      const signatureSpy = sandbox.spy(banxa, 'getBanxaSignature');
      let sentBody;
      banxa.request = {
        post: (_url, opts, cb) => { sentBody = opts.body; return cb(null, { statusCode: 200, body: 'data' }); },
      };
      Object.assign(req.body, {
        source_amount: '100',
        blockchain: 'BTC',
        payment_method: 'creditCard',
        payment_method_id: 6037,
        return_url_on_cancelled: 'return_url_on_cancelled1',
        return_url_on_failure: 'return_url_on_failure1',
        userId: 'userId1',
        email: 'other@example.com',
        mobile: '+15555550100',
        discount_code: 'discount_code1',
        refund_address: 'refund_address1',
        foo: 'bar'
      });

      await banxa.banxaCreateOrder(req);

      sentBody.should.deep.equal({
        account_reference: 'account_reference1',
        source: 'USD',
        source_amount: '100',
        target: 'BTC',
        wallet_address: 'wallet_address1',
        blockchain: 'BTC',
        payment_method_id: 6037,
        return_url_on_success: 'return_url_on_success1',
        return_url_on_cancelled: 'return_url_on_cancelled1',
        return_url_on_failure: 'return_url_on_failure1',
        meta_data: 'userId1'
      });
      signatureSpy.args[0][4].should.equal(sentBody);
    });

    it('should return only the order id and checkout_url', async () => {
      server.externalServices.banxa.request = {
        post: (_url, _opts, cb) => cb(null, {
          statusCode: 200,
          body: {
            data: {
              order: {
                id: 'order_id1',
                account_id: 'account_id1',
                account_reference: 'account_reference1',
                country: 'US',
                wallet_address: 'wallet_address1',
                checkout_url: 'checkout_url1'
              }
            }
          }
        }),
      };

      const data = await server.externalServices.banxa.banxaCreateOrder(req);

      data.should.deep.equal({ data: { order: { id: 'order_id1', checkout_url: 'checkout_url1' } } });
    });

    it('should return the error body as is when Banxa does not return an order', async () => {
      const errorBody = { errors: { status: 422, code: 1000, title: 'title1' } };
      server.externalServices.banxa.request = {
        post: (_url, _opts, cb) => cb(null, { statusCode: 422, body: errorBody }),
      };

      const data = await server.externalServices.banxa.banxaCreateOrder(req);

      data.should.deep.equal(errorBody);
    });

    it('should not send payment_method_id when payment_method is other', async () => {
      const banxa = server.externalServices.banxa;
      let sentBody;
      banxa.request = {
        post: (_url, opts, cb) => { sentBody = opts.body; return cb(null, { statusCode: 200, body: 'data' }); },
      };
      Object.assign(req.body, { payment_method: 'other', payment_method_id: 6037 });

      await banxa.banxaCreateOrder(req);

      sentBody.should.not.have.property('payment_method_id');
      sentBody.should.not.have.property('payment_method');
    });

    it('should return error if post returns error', async () => {
      const fakeRequest2 = {
        post: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaCreateOrder(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Banxa request failed with error (');
        err.message.should.equal('Failed to create Banxa order');
      };
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        post: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaCreateOrder(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa did not return order');
      };
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.source;
      try {
        await server.externalServices.banxa.banxaCreateOrder(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa\'s request missing arguments');
      }
    });

    it('should return error if banxa is commented in config', async () => {
      config.banxa = undefined;
      try {
        await server.externalServices.banxa.banxaCreateOrder(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa missing credentials');
      }
    });
  });

  describe('#banxaGetOrder', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          order_id: 'order_id1',
        }
      };
      server.externalServices.banxa.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.banxa.banxaGetOrder(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.banxa.banxaGetOrder(req);
      should.exist(data);
    });

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaGetOrder(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Banxa request failed with error (');
        err.message.should.equal('Failed to get Banxa order');
      };
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaGetOrder(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa did not return order');
      };
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.order_id;
      try {
        await server.externalServices.banxa.banxaGetOrder(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa\'s request missing arguments');
      }
    });

    it('should build the order path and query from valid inputs', async () => {
      const get = sandbox.spy(fakeRequest, 'get');
      req.body.order_id = '01a2354e90687528aef1f862e65b0a4c';
      req.body.fx_currency = 'USD';
      await server.externalServices.banxa.banxaGetOrder(req);
      get.calledOnce.should.equal(true);
      get.args[0][0].should.equal('api1/orders/01a2354e90687528aef1f862e65b0a4c?fx_currency=USD');
    });

    for (const orderId of ['', '?a=1&b=2', '?a=1', '.', '..', '../x', 'abc/def', 'abc%3Fa=1', 'abc#x', 'a'.repeat(65), 123, ['abc'], { a: 1 }, null]) {
      it(`should reject invalid order_id ${JSON.stringify(orderId)} without calling Banxa`, async () => {
        const get = sandbox.spy(fakeRequest, 'get');
        req.body.order_id = orderId;
        try {
          await server.externalServices.banxa.banxaGetOrder(req);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Banxa\'s \'order_id\' property is invalid');
        }
        get.called.should.equal(false);
      });
    }

    for (const fxCurrency of ['USD&a=1', 'US', 'usd/', ['USD'], 840]) {
      it(`should reject invalid fx_currency ${JSON.stringify(fxCurrency)} without calling Banxa`, async () => {
        const get = sandbox.spy(fakeRequest, 'get');
        req.body.fx_currency = fxCurrency;
        try {
          await server.externalServices.banxa.banxaGetOrder(req);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Banxa\'s \'fx_currency\' property is invalid');
        }
        get.called.should.equal(false);
      });
    }

    it('should return error if banxa is commented in config', async () => {
      config.banxa = undefined;

      try {
        await server.externalServices.banxa.banxaGetOrder(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa missing credentials');
      }
    });
  });

  describe('#handleWebhook', () => {
    let body;
    const webhookPath = '/bws/api/v1/service/banxa/webhook';

    function banxaAuthHeader(secret, apiKey, nonce, rawBody, signedPath = webhookPath) {
      const signingString = `POST\n${signedPath}\n${nonce}\n${rawBody}`;
      const sig = crypto.createHmac('sha256', secret).update(signingString).digest('hex');
      return `Bearer ${apiKey}:${sig}:${nonce}`;
    }

    beforeEach(() => {
      body = {
        order_id: 'order1',
        status: 'complete',
        order_type: 'CRYPTO-BUY',
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:05:00Z',
        fiat_amount: '100',
        fiat_currency: 'USD',
        crypto_amount: '0.002',
        crypto_coin: 'BTC',
        payment_method: 'card',
        metadata: 'user1'
      };
      req = { headers: {}, body, baseUrl: '/bws/api', path: '/v1/service/banxa/webhook' };
    });

    it('should verify and parse a valid webhook payload', () => {
      const nonce = Date.now().toString();
      req.headers['authorization'] = banxaAuthHeader('secretKey2', 'apiKey2', nonce, JSON.stringify(body));
      const { event } = server.externalServices.banxa.handleWebhook(req);
      event.partner.should.equal('banxa');
      event.externalId.should.equal('order1');
      event.status.should.equal('complete');
      event.eventName.should.equal('complete');
      event.createdAt.should.equal('2024-01-01T00:00:00Z');
      event.updatedAt.should.equal('2024-01-01T00:05:00Z');
      event.deliveryVersion.should.equal('2024-01-01T00:05:00Z');
      event.fiatAmount.should.equal(100);
      event.fiatCurrency.should.equal('USD');
      event.cryptoAmount.should.equal(0.002);
      event.cryptoCurrency.should.equal('BTC');
      event.paymentMethod.should.equal('card');
      event.userId.should.equal('user1');
      event.env.should.equal('production');
    });

    it('should prefer metadata over external_id for userId when both are present', () => {
      body.metadata = 'user2';
      const nonce = Date.now().toString();
      req.headers['authorization'] = banxaAuthHeader('secretKey2', 'apiKey2', nonce, JSON.stringify(body));
      const { event } = server.externalServices.banxa.handleWebhook(req);
      event.userId.should.equal('user2');
    });

    it('should verify against a distinct webhookSecretKey when configured', () => {
      config.banxa.production.webhookSecretKey = 'distinctWebhookSecret';
      const nonce = Date.now().toString();
      req.headers['authorization'] = banxaAuthHeader('distinctWebhookSecret', 'apiKey2', nonce, JSON.stringify(body));
      const { event } = server.externalServices.banxa.handleWebhook(req);
      event.env.should.equal('production');
    });

    it('should resolve env to sandbox when the sandbox key matches', () => {
      const nonce = Date.now().toString();
      req.headers['authorization'] = banxaAuthHeader('secretKey1', 'apiKey1', nonce, JSON.stringify(body));
      const { event } = server.externalServices.banxa.handleWebhook(req);
      event.env.should.equal('sandbox');
    });

    it('should throw if the signature does not match', () => {
      const nonce = Date.now().toString();
      req.headers['authorization'] = banxaAuthHeader('wrongSecret', 'apiKey2', nonce, JSON.stringify(body));
      try {
        server.externalServices.banxa.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa webhook signature verification failed');
      }
    });

    it('should throw if the Authorization header is missing', () => {
      try {
        server.externalServices.banxa.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa webhook missing Authorization header');
      }
    });

    it('should sign against the configured webhookPath when a proxy rewrites the path', () => {
      config.banxa.production.webhookPath = '/public/banxa/webhook';
      const nonce = Date.now().toString();
      req.headers['authorization'] = banxaAuthHeader('secretKey2', 'apiKey2', nonce, JSON.stringify(body), '/public/banxa/webhook');
      const { event } = server.externalServices.banxa.handleWebhook(req);
      event.env.should.equal('production');
    });

    it('should throw if no secretKey is configured', () => {
      config.banxa.production.secretKey = undefined;
      config.banxa.sandbox.secretKey = undefined;
      const nonce = Date.now().toString();
      req.headers['authorization'] = banxaAuthHeader('secretKey2', 'apiKey2', nonce, JSON.stringify(body));
      try {
        server.externalServices.banxa.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa webhook secret not configured');
      }
    });

    it('should return error if banxa is commented in config', () => {
      config.banxa = undefined;
      try {
        server.externalServices.banxa.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa missing credentials');
      }
    });
  });

  describe('URL injection (signed query values)', () => {
    for (const [method, field] of [['banxaGetPaymentMethods', 'source'], ['banxaGetPaymentMethods', 'target'], ['banxaGetQuote', 'source'], ['banxaGetQuote', 'target'], ['banxaGetQuote', 'account_reference'], ['banxaGetQuote', 'blockchain'], ['banxaGetQuote', 'payment_method_id']]) {
      for (const bad of ['usd&a=1', 'usd#x', 'usd?x', 'usd=x', 'usd%26x', 'u sd', ['usd'], { a: 1 }]) {
        it(`${method} should reject ${field} ${JSON.stringify(bad)} without calling Banxa`, async () => {
          const get = sandbox.spy(fakeRequest, 'get');
          server.externalServices.banxa.request = fakeRequest;
          req = { headers: {}, body: { env: 'sandbox', source: 'USD', target: 'BTC', [field]: bad } };
          try {
            await server.externalServices.banxa[method](req);
            should.fail('should have thrown');
          } catch (err) {
            err.message.should.equal(`Banxa's '${field}' property is invalid`);
          }
          get.called.should.equal(false);
        });
      }
    }

    it('banxaGetQuote should send valid values unencoded, as signed', async () => {
      const get = sandbox.spy(fakeRequest, 'get');
      server.externalServices.banxa.request = fakeRequest;
      req = { headers: {}, body: { env: 'sandbox', source: 'USD', target: 'BTC', source_amount: 100.5, account_reference: 'a+b@example.com' } };
      await server.externalServices.banxa.banxaGetQuote(req);
      get.args[0][0].should.equal('api1/prices?source=USD&target=BTC&source_amount=100.5&account_reference=a+b@example.com');
    });
  });
});
