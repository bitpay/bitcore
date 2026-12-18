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

// RSA keypair used to sign/verify the Simplex webhook JWT (X-Signature-SHA256).
const { privateKey: simplexPrivateKey, publicKey: simplexPublicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});

function buildSimplexJwt(privateKey: string, exp?: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ exp })).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const signature = crypto.createSign('RSA-SHA256').update(signingInput).sign(privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
}

describe('Simplex integration', () => {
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
    config.simplex = {
      sandbox: {
        apiKey: 'apiKey1',
        api: 'api1',
        apiSell: 'apiSell1',
        appProviderId: 'appProviderId1',
        appSellRefId: 'appSellRefId1',
        publicKey: 'publicKey1'
      },
      production: {
        apiKey: 'apiKey2',
        api: 'api2',
        apiSell: 'apiSell2',
        appProviderId: 'appProviderId2',
        appSellRefId: 'appSellRefId2',
        publicKey: 'publicKey2'
      },
      sandboxWeb: {
        apiKey: 'apiKey3',
        api: 'api3',
        apiSell: 'apiSell3',
        appProviderId: 'appProviderId3',
        appSellRefId: 'appSellRefId3',
        publicKey: 'publicKey3'
      },
      productionWeb: {
        apiKey: 'apiKey4',
        api: 'api4',
        apiSell: 'apiSell4',
        appProviderId: 'appProviderId4',
        appSellRefId: 'appSellRefId4',
        publicKey: 'publicKey4'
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

  describe('#simplexGetCurrencies', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox'
        },
      };
      server.externalServices.simplex.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.simplex.simplexGetCurrencies(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.simplex.simplexGetCurrencies(req);
      should.exist(data);
    });

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.simplex.request = fakeRequest2;
      try {
        await server.externalServices.simplex.simplexGetCurrencies(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Simplex request failed with error (');
        err.message.should.equal('Failed to get Simplex supported currencies');
      }
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.simplex.request = fakeRequest2;
      try {
        await server.externalServices.simplex.simplexGetCurrencies(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex did not return supported currencies');
      }
    });

    it('should return error if simplex is commented in config', async () => {
      config.simplex = undefined;
      try {
        await server.externalServices.simplex.simplexGetCurrencies(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex missing credentials');
      }
    });
  });

  describe('#simplexGetQuote', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox'
        },
        ip: '1.2.3.4'
      };
      server.externalServices.simplex.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.simplex.simplexGetQuote(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.simplex.simplexGetQuote(req);
      should.exist(data);
    });

    it('should forward the deviceIp as client_ip for web context', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: 'data' });
        },
      };
      req.body.context = 'web';
      req.body.deviceIp = '203.0.113.42';
      await server.externalServices.simplex.simplexGetQuote(req);
      capturedBody.client_ip.should.equal('203.0.113.42');
    });

    it('should canonicalize an IPv4-mapped IPv6 deviceIp for web context', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: 'data' });
        },
      };
      req.body.context = 'web';
      req.body.deviceIp = '::ffff:203.0.113.42';
      await server.externalServices.simplex.simplexGetQuote(req);
      capturedBody.client_ip.should.equal('203.0.113.42');
    });

    it('should not leak deviceIp into the body sent to Simplex', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: 'data' });
        },
      };
      req.body.context = 'web';
      req.body.deviceIp = '203.0.113.42';
      await server.externalServices.simplex.simplexGetQuote(req);
      should.not.exist(capturedBody.deviceIp);
    });

    it('should ignore a body deviceIp for non-web context and use the request IP', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: 'data' });
        },
      };
      req.headers['x-forwarded-for'] = '198.51.100.7';
      req.body.deviceIp = '203.0.113.42';
      await server.externalServices.simplex.simplexGetQuote(req);
      capturedBody.client_ip.should.equal('198.51.100.7');
    });

    it('should fall back to the request IP for web context when deviceIp is not forwarded', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: 'data' });
        },
      };
      req.body.context = 'web';
      req.headers['x-forwarded-for'] = '198.51.100.7';
      await server.externalServices.simplex.simplexGetQuote(req);
      capturedBody.client_ip.should.equal('198.51.100.7');
    });

    it('should return error if post returns error', async () => {
      const fakeRequest2 = {
        post: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.simplex.request = fakeRequest2;
      try {
        await server.externalServices.simplex.simplexGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Simplex request failed with error (');
        err.message.should.equal('Failed to get Simplex quote');
      }
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        post: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.simplex.request = fakeRequest2;
      try {
        await server.externalServices.simplex.simplexGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex did not return a quote');
      }
    });

    it('should return error if simplex is commented in config', async () => {
      config.simplex = undefined;

      try {
        await server.externalServices.simplex.simplexGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        should.exist(err);
        err.message.should.equal('Simplex missing credentials');
      }
    });
  });

  describe('#simplexGetSellQuote', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          userCountry: 'LT',
          base_currency: 'BTC',
          base_amount: 1000000,
          quote_currency: 'EUR',
          pp_payment_method: 'sepa'
        }
      };
      server.externalServices.simplex.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.simplex.simplexGetSellQuote(req);
      should.exist(data);
    });

    it('should work properly if req is OK for web', async () => {
      req.body.context = 'web';
      const data = await server.externalServices.simplex.simplexGetSellQuote(req);
      should.exist(data);
    });

    it('should URI-encode the query values', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.simplex.simplexGetSellQuote(req);
      spy.args[0][0].should.equal('apiSell1/v3/quote?base_currency=BTC&base_amount=1000000&quote_currency=EUR&pp_payment_method=sepa');

      req.body.quote_currency = 'EUR&a=1';
      req.body.pp_payment_method = 'sepa#x';
      await server.externalServices.simplex.simplexGetSellQuote(req);
      spy.args[1][0].should.equal('apiSell1/v3/quote?base_currency=BTC&base_amount=1000000&quote_currency=EUR%26a%3D1&pp_payment_method=sepa%23x');
    });

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.simplex.request = fakeRequest2;
      try {
        await server.externalServices.simplex.simplexGetSellQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Simplex request failed with error (');
        err.message.should.equal('Failed to get Simplex sell quote');
      }
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.simplex.request = fakeRequest2;
      try {
        await server.externalServices.simplex.simplexGetSellQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex did not return a sell quote');
      }
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.base_amount;
      try {
        await server.externalServices.simplex.simplexGetSellQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex\'s request missing arguments');
      }
    });

    it('should return error if simplex is commented in config', async () => {
      config.simplex = undefined;
      try {
        await server.externalServices.simplex.simplexGetSellQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex missing credentials');
      }
    });
  });

  describe('#simplexPaymentRequest', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'production',
          account_details: {
          },
          transaction_details: {
            payment_details: {
            }
          }
        },
        ip: '1.2.3.4'
      };

      fakeRequest = {
        post: (_url, _opts, _cb) => { return _cb(null, { body: {} }); },
      };
      server.externalServices.simplex.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.simplex.simplexPaymentRequest(req);
      should.exist(data);
    });

    it('should forward the deviceIp as account_details.signup_login.ip for web context', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: {} });
        },
      };
      req.body.context = 'web';
      req.body.deviceIp = '203.0.113.42';
      await server.externalServices.simplex.simplexPaymentRequest(req);
      capturedBody.account_details.signup_login.ip.should.equal('203.0.113.42');
    });

    it('should canonicalize an IPv4-mapped IPv6 deviceIp for web context', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: {} });
        },
      };
      req.body.context = 'web';
      req.body.deviceIp = '::ffff:203.0.113.42';
      await server.externalServices.simplex.simplexPaymentRequest(req);
      capturedBody.account_details.signup_login.ip.should.equal('203.0.113.42');
    });

    it('should not leak deviceIp into the body sent to Simplex', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: {} });
        },
      };
      req.body.context = 'web';
      req.body.deviceIp = '203.0.113.42';
      await server.externalServices.simplex.simplexPaymentRequest(req);
      should.not.exist(capturedBody.deviceIp);
    });

    it('should ignore a body deviceIp for non-web context and use the request IP', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: {} });
        },
      };
      req.headers['x-forwarded-for'] = '198.51.100.7';
      req.body.deviceIp = '203.0.113.42';
      await server.externalServices.simplex.simplexPaymentRequest(req);
      capturedBody.account_details.signup_login.ip.should.equal('198.51.100.7');
    });

    it('should fall back to the request IP for web context when deviceIp is not forwarded', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: {} });
        },
      };
      req.body.context = 'web';
      req.headers['x-forwarded-for'] = '198.51.100.7';
      await server.externalServices.simplex.simplexPaymentRequest(req);
      capturedBody.account_details.signup_login.ip.should.equal('198.51.100.7');
    });

    it('should forward the client account_details fields Simplex needs', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: {} });
        },
      };
      req.body.account_details = {
        app_version_id: '14.50.0',
        app_end_user_id: 'aBcD1234eFgH5678iJkL90',
        app_install_date: '2025-01-02T03:04:05.000Z',
        email: 'user@example.com',
        phone: '+15555550100',
        signup_login: { user_agent: 'UA', timestamp: '2026-12-18T00:00:00.000Z' }
      };
      await server.externalServices.simplex.simplexPaymentRequest(req);
      const accountDetails = capturedBody.account_details;
      accountDetails.app_provider_id.should.equal('appProviderId2');
      accountDetails.app_version_id.should.equal('14.50.0');
      accountDetails.app_end_user_id.should.equal('aBcD1234eFgH5678iJkL90');
      accountDetails.app_install_date.should.equal('2025-01-02T03:04:05.000Z');
      accountDetails.email.should.equal('user@example.com');
      accountDetails.phone.should.equal('+15555550100');
      accountDetails.signup_login.user_agent.should.equal('UA');
      accountDetails.signup_login.timestamp.should.equal('2026-12-18T00:00:00.000Z');
    });

    it('should accept a walletId as app_end_user_id', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: {} });
        },
      };
      req.body.account_details = { app_version_id: '14.0.0', app_end_user_id: '5c1d7b9e-2f3a-4b6c-8d0e-1f2a3b4c5d6e' };
      await server.externalServices.simplex.simplexPaymentRequest(req);
      capturedBody.account_details.app_end_user_id.should.equal('5c1d7b9e-2f3a-4b6c-8d0e-1f2a3b4c5d6e');
    });

    it('should not forward unexpected account_details or top-level fields', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: {} });
        },
      };
      req.body.account_details = { app_version_id: '14.50.0', app_end_user_id: 'eid1', app_provider_id: 'other', extra: 'x' };
      req.body.extra = 'x';
      await server.externalServices.simplex.simplexPaymentRequest(req);
      capturedBody.account_details.app_provider_id.should.equal('appProviderId2');
      should.not.exist(capturedBody.account_details.extra);
      should.not.exist(capturedBody.extra);
      should.not.exist(capturedBody.env);
    });

    it('should remove a duplicated protocol from original_http_ref_url', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: {} });
        },
      };
      req.body.transaction_details.payment_details.original_http_ref_url = 'https://https://bws.bitpay.com/static/simplex/';
      await server.externalServices.simplex.simplexPaymentRequest(req);
      capturedBody.transaction_details.payment_details.original_http_ref_url.should.equal('https://bws.bitpay.com/static/simplex/');
    });

    it('should not modify a valid original_http_ref_url', async () => {
      let capturedBody;
      server.externalServices.simplex.request = {
        post: (_url, opts, cb) => {
          capturedBody = opts.body;
          return cb(null, { body: {} });
        },
      };
      req.body.transaction_details.payment_details.original_http_ref_url = 'https://bws.bitpay.com/static/simplex/';
      await server.externalServices.simplex.simplexPaymentRequest(req);
      capturedBody.transaction_details.payment_details.original_http_ref_url.should.equal('https://bws.bitpay.com/static/simplex/');
    });

    it('should return error if post returns error', async () => {
      const fakeRequest2 = {
        post: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.simplex.request = fakeRequest2;
      try {
        await server.externalServices.simplex.simplexPaymentRequest(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Simplex request failed with error (');
        err.message.should.equal('Failed to get Simplex payment data');
      }
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        post: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.simplex.request = fakeRequest2;
      try {
        await server.externalServices.simplex.simplexPaymentRequest(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex did not return payment data');
      }
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.transaction_details;
      try {
        await server.externalServices.simplex.simplexPaymentRequest(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex\'s request missing arguments');
      }
    });

    it('should return error if payment_details is missing', async () => {
      delete req.body.transaction_details.payment_details;
      try {
        await server.externalServices.simplex.simplexPaymentRequest(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex\'s request missing arguments');
      }
    });

    it('should return error if simplex is commented in config', async () => {
      config.simplex = undefined;

      try {
        await server.externalServices.simplex.simplexPaymentRequest(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex missing credentials');
      }
    });
  });

  describe('#simplexSellPaymentRequest', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'production',     
          userCountry: 'LT',
          referer_url: 'https://referer_url.com/',
          return_url: 'https://return_url.com/',
          txn_details: { quote_id: 'quote_id_1' },
        },
        ip: '1.2.3.4'
      };

      fakeRequest = {
        post: (_url, _opts, _cb) => { return _cb(null, { body: {} }); },
      };
      server.externalServices.simplex.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.simplex.simplexSellPaymentRequest(req);
      should.exist(data);
    });

    it('should return error if post returns error', async () => {
      const fakeRequest2 = {
        post: (_url, _opts, _cb) => { return _cb(new Error('Error'), null); },
      };

      server.externalServices.simplex.request = fakeRequest2;
      try {
        await server.externalServices.simplex.simplexSellPaymentRequest(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Simplex request failed with error (');
        err.message.should.equal('Failed to initiate Simplex sell payment');
      }
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        post: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.simplex.request = fakeRequest2;
      try {
        await server.externalServices.simplex.simplexSellPaymentRequest(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex did not return sell data');
      }
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.return_url;

      try {
        await server.externalServices.simplex.simplexSellPaymentRequest(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex\'s request missing arguments');
      }
    });

    it('should return error if simplex is commented in config', async () => {
      config.simplex = undefined;

      try {
        await server.externalServices.simplex.simplexSellPaymentRequest(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex missing credentials');
      }
    });
  });

  describe('#handleWebhook', () => {
    let body;

    beforeEach(() => {
      config.simplex.production.publicKeyWebhook = simplexPublicKey;
      body = {
        name: 'wallet_status_changed',
        event_id: 'evt1',
        payment: {
          id: 'payment1',
          created_at: '2024-01-01T00:00:00.000Z',
          fiat_total_amount: { amount: '100', currency: 'USD' },
          requested_digital_amount: { currency: 'BTC' },
          user_id: 'user1'
        }
      };
      req = { headers: {}, body };
    });

    it('should verify and parse a valid webhook payload', () => {
      const exp = Math.floor(Date.now() / 1000) + 300;
      req.headers['x-signature-sha256'] = buildSimplexJwt(simplexPrivateKey, exp);
      const { event } = server.externalServices.simplex.handleWebhook(req);
      event.partner.should.equal('simplex');
      event.externalId.should.equal('payment1');
      event.status.should.equal('wallet_status_changed');
      event.deliveryVersion.should.equal('evt1');
      event.fiatAmount.should.equal(100);
      event.fiatCurrency.should.equal('USD');
      event.cryptoCurrency.should.equal('BTC');
      event.userId.should.equal('user1');
      event.env.should.equal('production');
    });

    it('should throw if the JWT is expired', () => {
      const exp = Math.floor(Date.now() / 1000) - 60;
      req.headers['x-signature-sha256'] = buildSimplexJwt(simplexPrivateKey, exp);
      try {
        server.externalServices.simplex.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex webhook signature verification failed');
      }
    });

    it('should throw if the signature does not match', () => {
      const { privateKey: otherKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
      });
      const exp = Math.floor(Date.now() / 1000) + 300;
      req.headers['x-signature-sha256'] = buildSimplexJwt(otherKey, exp);
      try {
        server.externalServices.simplex.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex webhook signature verification failed');
      }
    });

    it('should throw if the signature header is missing while a public key is configured', () => {
      try {
        server.externalServices.simplex.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex webhook missing X-Signature-SHA256 header');
      }
    });

    it('should throw if the JWT has no exp', () => {
      req.headers['x-signature-sha256'] = buildSimplexJwt(simplexPrivateKey);
      try {
        server.externalServices.simplex.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex webhook signature verification failed');
      }
    });

    it('should throw if no publicKeyWebhook is configured', () => {
      delete config.simplex.production.publicKeyWebhook;
      delete config.simplex.sandbox?.publicKeyWebhook;
      req.headers['x-signature-sha256'] = buildSimplexJwt(simplexPrivateKey, Math.floor(Date.now() / 1000) + 300);
      try {
        server.externalServices.simplex.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex webhook public key not configured');
      }
    });

    it('should return error if simplex is commented in config', () => {
      config.simplex = undefined;
      try {
        server.externalServices.simplex.handleWebhook(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Simplex missing credentials');
      }
    });
  });

  describe('credential redaction in logs', () => {
    it('should not log the public key when a request fails', async () => {
      const loggerWarn = logger.warn as sinon.SinonStub;
      server.externalServices.simplex.request = {
        get: (_url, _opts, cb) => cb(null, { statusCode: 400, body: {} }),
      };
      req = { headers: {}, body: { env: 'sandbox' } };
      await server.externalServices.simplex.simplexGetCurrencies(req);
      loggerWarn.callCount.should.equal(1);
      loggerWarn.args[0][0].should.equal('Simplex request failed with status code 400: api1/v2/supported_crypto_currencies?public_key=***');
    });
  });
});
