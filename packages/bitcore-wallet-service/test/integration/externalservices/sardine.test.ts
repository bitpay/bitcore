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

describe('Sardine integration', () => {
  const sandbox = sinon.createSandbox();
  let server;
  let wallet;
  let fakeRequest;
  let req;
  let loggerError: sinon.SinonStub;

  before(async () => {
    await helpers.before();
  });
  
  beforeEach(async () => {
    config.sardine = {
      sandbox: {
        api: 'api1',
        secretKey: 'secretKey1',
        clientId: 'clientId1',
      },
      production: {
        api: 'api2',
        secretKey: 'secretKey2',
        clientId: 'clientId2',
      },
      sandboxWeb: {
        api: 'api3',
        secretKey: 'secretKey3',
        clientId: 'clientId3',
      },
      productionWeb: {
        api: 'api4',
        secretKey: 'secretKey4',
        clientId: 'clientId4',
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

    (server = await util.promisify(WalletService.getInstanceWithAuth).call(WalletService, {
      // test assumes wallet's copayer[0] is TestData's copayer[0]
      copayerId: wallet.copayers[0].id,
      message: 'hello world',
      signature: sig,
      clientVersion: 'bwc-2.0.0',
      walletId: '123',
    }));
    sandbox.stub(logger, 'warn');
    loggerError = sandbox.stub(logger, 'error');
  });

  afterEach(() => {
    sandbox.restore();
  });

  after(async () => {
    await helpers.after();
  });

  describe('#sardineGetQuote', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          asset_type: 'BTC',
          network: 'bitcoin',
          total: 50,
          currency: 'USD',
          paymentType: 'debit',
          quote_type: 'buy'
        }
      };
      server.externalServices.sardine.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.sardine.sardineGetQuote(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.sardine.sardineGetQuote(req);
      should.exist(data);
    });

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.sardine.request = fakeRequest2;
      try {
        await server.externalServices.sardine.sardineGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Sardine request failed with error (');
        err.message.should.equal('Failed to get Sardine quote');
      };
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.sardine.request = fakeRequest2;
      try {
        await server.externalServices.sardine.sardineGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine did not return a quote');
      };
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.asset_type;
      try {
        await server.externalServices.sardine.sardineGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine\'s request missing arguments');
      }
    });

    it('should return error if sardine is commented in config', async () => {
      config.sardine = undefined;
      try {
        await server.externalServices.sardine.sardineGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine missing credentials');
      }
    });
  });

  describe('#sardineGetCurrencyLimits', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
        }
      };
      server.externalServices.sardine.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.sardine.sardineGetCurrencyLimits(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.sardine.sardineGetCurrencyLimits(req);
      should.exist(data);
    });

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.sardine.request = fakeRequest2;
      try {
        await server.externalServices.sardine.sardineGetCurrencyLimits(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Sardine request failed with error (');
        err.message.should.equal('Failed to get Sardine currency limits');
      };
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.sardine.request = fakeRequest2;
      try {
        await server.externalServices.sardine.sardineGetCurrencyLimits(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine did not return currency limits');
      };
    });

    it('should return error if sardine is commented in config', async () => {
      config.sardine = undefined;
      try {
        await server.externalServices.sardine.sardineGetCurrencyLimits(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine missing credentials');
      }
    });
  });

  describe('#sardineGetToken', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          referenceId: 'referenceId1',
          externalUserId: 'externalUserId1',
          customerId: 'customerId1',
        }
      };
      server.externalServices.sardine.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.sardine.sardineGetToken(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.sardine.sardineGetToken(req);
      should.exist(data);
    });

    it('should return error if post returns error', async () => {
      const fakeRequest2 = {
        post: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.sardine.request = fakeRequest2;
      try {
        await server.externalServices.sardine.sardineGetToken(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Sardine request failed with error (');
        err.message.should.equal('Failed to get Sardine token');
      };
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        post: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.sardine.request = fakeRequest2;
      try {
        await server.externalServices.sardine.sardineGetToken(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine did not return a token');
      };
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.referenceId;
      try {
        await server.externalServices.sardine.sardineGetToken(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine\'s request missing arguments');
      }
    });

    it('should return error if sardine is commented in config', async () => {
      config.sardine = undefined;
      try {
        await server.externalServices.sardine.sardineGetToken(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine missing credentials');
      }
    });
  });

  describe('#sardineGetSupportedTokens', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
        }
      };
      server.externalServices.sardine.request = fakeRequest;
    });

    it('should work properly if req is OK', async() => {
      const data = await server.externalServices.sardine.sardineGetSupportedTokens(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async() => {
      req.body.context = 'web';
      const data = await server.externalServices.sardine.sardineGetSupportedTokens(req);
      should.exist(data);
    });

    it('should return error if get returns error', async() => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.sardine.request = fakeRequest2;
      try {
        await server.externalServices.sardine.sardineGetSupportedTokens(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Sardine request failed with error (');
        err.message.should.equal('Failed to get Sardine supported tokens');
      };
    });

    it('should return error and not leak the response if body is empty', async() => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.sardine.request = fakeRequest2;
      try {
        await server.externalServices.sardine.sardineGetSupportedTokens(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine did not return supported tokens');
      };
    });

    it('should return error if sardine is commented in config', async() => {
      config.sardine = undefined;
      try {
        await server.externalServices.sardine.sardineGetSupportedTokens(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine missing credentials');
      }
    });
  });

  describe('#sardineGetOrdersDetails', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          orderId: 'orderId1',
        }
      };
      server.externalServices.sardine.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.sardine.sardineGetOrdersDetails(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.sardine.sardineGetOrdersDetails(req);
      should.exist(data);
    });

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.sardine.request = fakeRequest2;
      try {
        await server.externalServices.sardine.sardineGetOrdersDetails(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Sardine request failed with error (');
        err.message.should.equal('Failed to get Sardine order details');
      };
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.sardine.request = fakeRequest2;
      try {
        await server.externalServices.sardine.sardineGetOrdersDetails(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine did not return order details');
      };
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.orderId;
      try {
        await server.externalServices.sardine.sardineGetOrdersDetails(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine\'s request missing arguments');
      }
    });

    it('should work properly if orderId is not present but externalUserId is', async () => {
      delete req.body.orderId;
      req.body.externalUserId = 'externalUserId1';
      const data = await server.externalServices.sardine.sardineGetOrdersDetails(req);
      should.exist(data);
    });

    it('should return error if sardine is commented in config', async () => {
      config.sardine = undefined;
      try {
        await server.externalServices.sardine.sardineGetOrdersDetails(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine missing credentials');
      }
    });
  });

  describe('#handleWebhook', () => {
    const webhookSecret = 'sardineWebhookSecret1';
    let body;

    beforeEach(() => {
      config.sardine.production.webhookSecret = webhookSecret;
      body = {
        eventType: 'processed',
        order: {
          id: 'order1',
          status: 'Processed',
          createdAt: '2024-01-01T00:00:00.000Z',
          fiatCurrency: 'USD',
          total: 100,
          assetType: 'BTC',
          userId: 'user1'
        }
      };
      req = { headers: {}, body };
    });

    it('should verify and parse a valid webhook payload', () => {
      const rawBody = JSON.stringify(body);
      const sig = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
      req.headers['x-sardine-signature'] = sig;
      const { event } = server.externalServices.sardine.handleWebhook(req);
      event.partner.should.equal('sardine');
      event.externalId.should.equal('order1');
      event.status.should.equal('Processed');
      event.eventName.should.equal('processed');
      event.fiatAmount.should.equal(100);
      event.fiatCurrency.should.equal('USD');
      event.cryptoCurrency.should.equal('BTC');
      event.userId.should.equal('user1');
      event.env.should.equal('production');
    });

    it('should parse a flat (non-nested) payload when there is no order wrapper', () => {
      req.body = {
        id: 'order2',
        status: 'complete',
        createdAt: '2024-01-02T00:00:00.000Z',
        fiatCurrency: 'EUR',
        total: 50,
        cryptoCurrency: 'ETH',
        externalUserId: 'user2'
      };
      req.headers['x-sardine-signature'] = crypto.createHmac('sha256', webhookSecret).update(JSON.stringify(req.body)).digest('hex');
      const { event } = server.externalServices.sardine.handleWebhook(req);
      event.externalId.should.equal('order2');
      event.eventName.should.equal('complete');
      event.fiatCurrency.should.equal('EUR');
      event.cryptoCurrency.should.equal('ETH');
      event.userId.should.equal('user2');
    });

    it('should throw if the signature does not match', () => {
      const rawBody = JSON.stringify(body);
      const sig = crypto.createHmac('sha256', 'wrongSecret').update(rawBody).digest('hex');
      req.headers['x-sardine-signature'] = sig;
      try {
        server.externalServices.sardine.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine webhook signature verification failed');
      }
    });

    it('should throw if the signature header is missing', () => {
      try {
        server.externalServices.sardine.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine webhook missing X-Sardine-Signature header');
      }
    });

    it('should throw if no webhookSecret is configured', () => {
      delete config.sardine.production.webhookSecret;
      req.headers['x-sardine-signature'] = 'some-signature';
      try {
        server.externalServices.sardine.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine webhook secret not configured');
      }
    });

    it('should return error if sardine is commented in config', () => {
      config.sardine = undefined;
      try {
        server.externalServices.sardine.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Sardine missing credentials');
      }
    });
  });

  describe('URL injection', () => {
    for (const bad of ['', '.', '..', '../../x', 'a/b', '?a=1', 'a?b', 'a#b', 'a%2Fb', 'a'.repeat(129), 123, ['abc'], { a: 1 }, null].filter(v => v)) {
      it(`sardineGetOrdersDetails should reject orderId ${JSON.stringify(bad)} without calling Sardine`, async () => {
        const get = sandbox.spy(fakeRequest, 'get');
        server.externalServices.sardine.request = fakeRequest;
        req = { headers: {}, body: { env: 'sandbox', orderId: bad } };
        try {
          await server.externalServices.sardine.sardineGetOrdersDetails(req);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Sardine\'s \'orderId\' property is invalid');
        }
        get.called.should.equal(false);
      });
    }

    it('should encode orders query values', async () => {
      const get = sandbox.spy(fakeRequest, 'get');
      server.externalServices.sardine.request = fakeRequest;
      req = { headers: {}, body: { env: 'sandbox', externalUserId: 'user1&a=1', limit: 5 } };
      await server.externalServices.sardine.sardineGetOrdersDetails(req);
      get.args[0][0].should.match(/\/v1\/orders\?externalUserId=user1%26a%3D1&limit=5$/);
    });

    it('should encode quote query values', async () => {
      const get = sandbox.spy(fakeRequest, 'get');
      server.externalServices.sardine.request = fakeRequest;
      req = { headers: {}, body: { env: 'sandbox', asset_type: 'btc', network: 'bitcoin', total: '100&x=1' } };
      await server.externalServices.sardine.sardineGetQuote(req);
      get.args[0][0].should.contain('total=100%26x%3D1');
    });
  });
});
