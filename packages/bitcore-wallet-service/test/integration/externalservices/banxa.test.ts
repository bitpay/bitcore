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
import { Defaults } from '../../../src/lib/common/defaults';
import logger from '../../../src/lib/logger';
import { createBanxaCreateOrderLimiter } from '../../../src/lib/routes/setup';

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
      const data = await server.externalServices.banxa.banxaGetQuote(req, server.walletId);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.banxa.banxaGetQuote(req, server.walletId);
      should.exist(data);
    });

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaGetQuote(req, server.walletId);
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
        await server.externalServices.banxa.banxaGetQuote(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa did not return quote');
      };
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.target;
      try {
        await server.externalServices.banxa.banxaGetQuote(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa\'s request missing arguments');
      }
    });

    it('should send the signing wallet ID as account_reference', async () => {
      server.walletId.should.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      const spy = sandbox.spy(fakeRequest, 'get');
      req.body.account_reference = server.walletId;
      await server.externalServices.banxa.banxaGetQuote(req, server.walletId);
      spy.args[0][0].should.contain(`account_reference=${server.walletId}`);
    });

    it('should send an account_reference that is not a wallet ID', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      req.body.account_reference = 'account_reference1';
      await server.externalServices.banxa.banxaGetQuote(req, server.walletId);
      spy.args[0][0].should.contain('account_reference=account_reference1');
    });

    it('should send a token wallet ID of the signing wallet as account_reference', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      const tokenWalletId = `${server.walletId}-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48`;
      req.body.account_reference = tokenWalletId;
      await server.externalServices.banxa.banxaGetQuote(req, server.walletId);
      spy.args[0][0].should.contain(`account_reference=${tokenWalletId}`);
    });

    it('should reject another wallet ID as account_reference without calling Banxa', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      req.body.account_reference = '5c1d7b9e-2f3a-4b6c-8d0e-1f2a3b4c5d6e';
      try {
        await server.externalServices.banxa.banxaGetQuote(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Invalid Banxa account_reference');
      }
      spy.called.should.equal(false);
    });

    it('should return error if banxa is commented in config', async () => {
      config.banxa = undefined;

      try {
        await server.externalServices.banxa.banxaGetQuote(req, server.walletId);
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
      const data = await server.externalServices.banxa.banxaCreateOrder(req, server.walletId);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.banxa.banxaCreateOrder(req, server.walletId);
      should.exist(data);
    });

    it('should return error if post returns error', async () => {
      const fakeRequest2 = {
        post: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.banxa.request = fakeRequest2;
      try {
        await server.externalServices.banxa.banxaCreateOrder(req, server.walletId);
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
        await server.externalServices.banxa.banxaCreateOrder(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa did not return order');
      };
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.source;
      try {
        await server.externalServices.banxa.banxaCreateOrder(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa\'s request missing arguments');
      }
    });

    it('should send the signing wallet ID as account_reference', async () => {
      const spy = sandbox.spy(fakeRequest, 'post');
      req.body.account_reference = server.walletId;
      await server.externalServices.banxa.banxaCreateOrder(req, server.walletId);
      spy.args[0][1].body.account_reference.should.equal(server.walletId);
    });

    it('should send an account_reference that is not a wallet ID', async () => {
      const spy = sandbox.spy(fakeRequest, 'post');
      await server.externalServices.banxa.banxaCreateOrder(req, server.walletId);
      spy.args[0][1].body.account_reference.should.equal('account_reference1');
    });

    it('should send a token wallet ID of the signing wallet as account_reference', async () => {
      const references = [
        `${server.walletId}-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48`,
        `${server.walletId}-EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`
      ];
      for (const reference of references) {
        const spy = sandbox.spy(fakeRequest, 'post');
        req.body.account_reference = reference;
        await server.externalServices.banxa.banxaCreateOrder(req, server.walletId);
        spy.args[0][1].body.account_reference.should.equal(reference);
        spy.restore();
      }
    });

    it('should reject another wallet ID as account_reference without calling Banxa', async () => {
      const otherWalletId = '5c1d7b9e-2f3a-4b6c-8d0e-1f2a3b4c5d6e';
      const references = [otherWalletId, `${otherWalletId}-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48`];
      const spy = sandbox.spy(fakeRequest, 'post');
      for (const reference of references) {
        req.body.account_reference = reference;
        try {
          await server.externalServices.banxa.banxaCreateOrder(req, server.walletId);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Invalid Banxa account_reference', reference);
        }
      }
      spy.called.should.equal(false);
    });

    it('should reject an account_reference that is not a string without calling Banxa', async () => {
      const spy = sandbox.spy(fakeRequest, 'post');
      for (const reference of [[server.walletId], { id: server.walletId }, 123]) {
        req.body.account_reference = reference;
        try {
          await server.externalServices.banxa.banxaCreateOrder(req, server.walletId);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Invalid Banxa account_reference');
        }
      }
      spy.called.should.equal(false);
    });

    it('should return error if banxa is commented in config', async () => {
      config.banxa = undefined;
      try {
        await server.externalServices.banxa.banxaCreateOrder(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Banxa missing credentials');
      }
    });
  });

  describe('#createBanxaCreateOrderLimiter', () => {
    const orderReq = ({ identity, ip }: { identity?: string; ip: string }) => {
      const headers = { ...(identity && { 'x-identity': identity }) };
      return { ip, headers, header: (name: string) => headers[name.toLowerCase()], body: {} };
    };
    const orderRes = () => ({
      statusCode: 200,
      setHeader: () => {},
      status(code) {
        this.statusCode = code;
        return this;
      },
      json: () => {},
      end: () => {},
      format(handlers) {
        handlers.json();
      },
    });
    const max = Defaults.RateLimit.banxaCreateOrder.max;
    const webProxyMax = Defaults.RateLimit.banxaCreateOrderWebProxy.max;
    let webProxyCopayerIds;
    let webProxyBanxaCreateOrderLimit;

    const countAllowed = (limiter, identity: string, requests: number) => {
      const next = sinon.spy();
      for (let i = 0; i < requests; i++) {
        limiter(orderReq({ identity, ip: '198.51.100.7' }), orderRes(), next);
      }
      return next.callCount;
    };

    beforeEach(() => {
      sandbox.stub(logger, 'info');
      webProxyCopayerIds = config.webProxyCopayerIds;
      webProxyBanxaCreateOrderLimit = config.webProxyBanxaCreateOrderLimit;
      config.webProxyCopayerIds = ['webProxyCopayer'];
      delete config.webProxyBanxaCreateOrderLimit;
    });

    afterEach(() => {
      config.webProxyCopayerIds = webProxyCopayerIds;
      config.webProxyBanxaCreateOrderLimit = webProxyBanxaCreateOrderLimit;
    });

    it('should count by copayer across IPs and return 429 over the limit', () => {
      const limiter = createBanxaCreateOrderLimiter({});
      const next = sinon.spy();
      let res;
      for (let i = 0; i <= max; i++) {
        res = orderRes();
        limiter(orderReq({ identity: 'copayer1', ip: `203.0.113.${i}` }), res, next);
      }
      next.callCount.should.equal(max);
      next.alwaysCalledWithExactly().should.equal(true);
      res.statusCode.should.equal(429);
    });

    it('should count each copayer separately', () => {
      const limiter = createBanxaCreateOrderLimiter({});
      const next = sinon.spy();
      for (let i = 0; i < max; i++) {
        limiter(orderReq({ identity: 'copayer1', ip: '203.0.113.1' }), orderRes(), next);
      }
      const res = orderRes();
      limiter(orderReq({ identity: 'copayer2', ip: '203.0.113.1' }), res, next);
      next.callCount.should.equal(max + 1);
      res.statusCode.should.equal(200);
    });

    it('should use webProxyBanxaCreateOrderLimit as the web proxy limit', () => {
      config.webProxyBanxaCreateOrderLimit = 30;
      const limiter = createBanxaCreateOrderLimiter({});
      countAllowed(limiter, 'webProxyCopayer', 31).should.equal(30);
    });

    it('should apply the default web proxy limit to the configured web proxy copayers', () => {
      const limiter = createBanxaCreateOrderLimiter({});
      const next = sinon.spy();
      let res;
      for (let i = 0; i <= webProxyMax; i++) {
        res = orderRes();
        limiter(orderReq({ identity: 'webProxyCopayer', ip: '198.51.100.7' }), res, next);
      }
      next.callCount.should.equal(webProxyMax);
      res.statusCode.should.equal(429);
    });

    it('should keep the copayer limit for copayers that are not the web proxy', () => {
      const limiter = createBanxaCreateOrderLimiter({});
      const next = sinon.spy();
      for (let i = 0; i < max; i++) {
        limiter(orderReq({ identity: 'webProxyCopayer', ip: '198.51.100.7' }), orderRes(), next);
      }
      let res;
      for (let i = 0; i <= max; i++) {
        res = orderRes();
        limiter(orderReq({ identity: 'copayer1', ip: '198.51.100.7' }), res, next);
      }
      next.callCount.should.equal(2 * max);
      res.statusCode.should.equal(429);
    });

    it('should not limit when webProxyCopayerIds is not set', () => {
      delete config.webProxyCopayerIds;
      const limiter = createBanxaCreateOrderLimiter({});
      const next = sinon.spy();
      for (let i = 0; i <= max; i++) {
        limiter(orderReq({ identity: 'copayer1', ip: '203.0.113.1' }), orderRes(), next);
      }
      next.callCount.should.equal(max + 1);
    });

    it('should not limit when the rate limiter is disabled', () => {
      const limiter = createBanxaCreateOrderLimiter({ ignoreRateLimiter: true });
      const next = sinon.spy();
      for (let i = 0; i <= max; i++) {
        limiter(orderReq({ identity: 'copayer1', ip: '203.0.113.1' }), orderRes(), next);
      }
      next.callCount.should.equal(max + 1);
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
});