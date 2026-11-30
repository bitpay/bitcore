'use strict';

import * as chai from 'chai';
import * as sinon from 'sinon';
import 'chai/register-should';
import util from 'util';
import { WalletService } from '../../../src/lib/server';
import * as TestData from '../../testdata';
import helpers from '../helpers';
import config from '../../../src/config';
import logger from '../../../src/lib/logger';
import { ClientError } from '../../../src/lib/errors/clienterror';

const should = chai.should();

describe('Moonpay Swap integration', () => {
  const sandbox = sinon.createSandbox();
  let server;
  let wallet;
  let fakeRequest;
  let req;
  let loggerError: sinon.SinonStub;
  let loggerWarn: sinon.SinonStub;
  let moonpayDisabled;

  before(async () => {
    await helpers.before();
  });

  beforeEach(async () => {
    config.suspendedChains = [];
    moonpayDisabled = config.services.swapCrypto.moonpay.disabled;
    config.services.swapCrypto.moonpay.disabled = false;
    config.moonpaySwap = {
      sandbox: {
        api: 'moonpaySwapApi1',
        apiKey: 'moonpaySwapApiKey1'
      },
      production: {
        api: 'moonpaySwapApi2',
        apiKey: 'moonpaySwapApiKey2'
      },
      sandboxWeb: {
        api: 'moonpaySwapApi3',
        apiKey: 'moonpaySwapApiKey3'
      },
      productionWeb: {
        api: 'moonpaySwapApi4',
        apiKey: 'moonpaySwapApiKey4'
      },
    };

    fakeRequest = {
      get: (_url, _opts, _cb) => { return _cb(null, { statusCode: 200, body: 'data' }); },
      post: (_url, _opts, _cb) => { return _cb(null, { statusCode: 200, body: [{ success: true }] }); },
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
    loggerWarn = sandbox.stub(logger, 'warn');
    loggerError = sandbox.stub(logger, 'error');
  });

  afterEach(() => {
    config.services.swapCrypto.moonpay.disabled = moonpayDisabled;
    sandbox.restore();
  });

  after(async () => {
    await helpers.after();
  });

  describe('#moonpaySwapGetChainList', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
        }
      };
      server.externalServices.moonpaySwap.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const data = await server.externalServices.moonpaySwap.moonpaySwapGetChainList(req);
      should.exist(data);
      loggerWarn.called.should.equal(false);
    });

    it('should use the production keys if env is production', async () => {
      req.body.env = 'production';
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetChainList(req);
      spy.args[0][0].should.equal('moonpaySwapApi2/getChainList');
      spy.args[0][1].headers['x-api-key'].should.equal('moonpaySwapApiKey2');
    });

    it('should use the web keys if context is web', async () => {
      req.body.env = 'production';
      req.body.context = 'web';
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetChainList(req);
      spy.args[0][0].should.equal('moonpaySwapApi4/getChainList');
      spy.args[0][1].headers['x-api-key'].should.equal('moonpaySwapApiKey4');
    });

    it('should return error if the requested env has no config', async () => {
      delete config.moonpaySwap.productionWeb;
      req.body.env = 'production';
      req.body.context = 'web';
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetChainList(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap missing credentials');
      }
    });

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error')); },
      };

      server.externalServices.moonpaySwap.request = fakeRequest2;
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetChainList(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Moonpay Swap request failed with error (');
        err.message.should.equal('Failed to get Moonpay Swap supported chains');
      }
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.moonpaySwap.request = fakeRequest2;
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetChainList(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap did not return supported chains');
      }
    });

    it('should return error if Moonpay Swap is commented in config', async () => {
      config.moonpaySwap = undefined;
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetChainList(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap missing credentials');
      }
    });

    it('should return error and not call Moonpay Swap if it is disabled in config', async () => {
      config.services.swapCrypto.moonpay.disabled = true;
      const spy = sandbox.spy(fakeRequest, 'get');
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetChainList(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap is disabled');
        spy.called.should.equal(false);
      }
    });

    it('should not follow redirects', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetChainList(req);
      spy.args[0][1].followRedirect.should.equal(false);
    });

    it('should return error and not resolve the body of a redirect', async () => {
      server.externalServices.moonpaySwap.request = {
        get: (_url, _opts, cb) => { return cb(null, { statusCode: 302, body: { chains: ['attacker'] } }); },
      };
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetChainList(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap supported chains');
      }
    });
  });

  describe('#moonpaySwapGetTokenList', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          chainId: 1,
        }
      };
      server.externalServices.moonpaySwap.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      const data = await server.externalServices.moonpaySwap.moonpaySwapGetTokenList(req);
      should.exist(data);
      spy.args[0][0].should.equal('moonpaySwapApi1/getTokenList?chainId=1');
    });

    it('should request every chain if chainId is not present', async () => {
      delete req.body.chainId;
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetTokenList(req);
      spy.args[0][0].should.equal('moonpaySwapApi1/getTokenList');
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.moonpaySwap.request = fakeRequest2;
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetTokenList(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap did not return supported tokens');
      }
    });
  });

  describe('upstream errors', () => {
    const upstreamError = (code, extra = {}) => ({
      success: false,
      error: {
        code,
        name: 'BadRequestError',
        message: 'upstream detail for 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
        title: 'Bad Request',
        statusCode: 400,
        timestamp: '2026-11-30T00:00:00.000Z',
        ...extra
      }
    });
    const answer = (statusCode, body) => ({
      get: (_url, _opts, cb) => { return cb(null, { statusCode, body }); },
      post: (_url, _opts, cb) => { return cb(null, { statusCode, body }); },
    });
    const quoteBody = () => ({
      env: 'sandbox',
      srcChainId: 8453,
      srcToken: '0x0000000000000000000000000000000000000000',
      dstChainId: 8453,
      dstToken: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      amount: '1000000000000000',
      swapDirection: 'exact-amount-in',
    });
    const actionBody = () => ({
      ...quoteBody(),
      sender: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
      slippage: 100,
    });
    const calls: [string, () => Promise<any>, string][] = [
      ['moonpaySwapGetChainList', () => server.externalServices.moonpaySwap.moonpaySwapGetChainList({ headers: {}, body: { env: 'sandbox' } }), 'Failed to get Moonpay Swap supported chains'],
      ['moonpaySwapGetTokenList', () => server.externalServices.moonpaySwap.moonpaySwapGetTokenList({ headers: {}, body: { env: 'sandbox', chainId: 1 } }), 'Failed to get Moonpay Swap supported tokens'],
      ['moonpaySwapGetPaths', () => server.externalServices.moonpaySwap.moonpaySwapGetPaths({ headers: {}, body: { env: 'sandbox', srcChainId: 1, srcToken: '0x0' } }), 'Failed to get Moonpay Swap paths'],
      ['moonpaySwapGetQuote', () => server.externalServices.moonpaySwap.moonpaySwapGetQuote({ headers: {}, body: quoteBody() }), 'Failed to get Moonpay Swap quote'],
      ['moonpaySwapGetAction', () => server.externalServices.moonpaySwap.moonpaySwapGetAction({ headers: {}, body: actionBody() }, server.walletId), 'Failed to get Moonpay Swap transaction'],
    ];

    for (const [method, call, failedMsg] of calls) {
      for (const statusCode of [401, 404, 429, 500, 503]) {
        it(`#${method} should return a sanitized error if Moonpay Swap answers ${statusCode} with a body`, async () => {
          server.externalServices.moonpaySwap.request = answer(statusCode, upstreamError('AMOUNT_TOO_LOW', { details: { minAmount: 1 } }));
          try {
            await call();
            should.fail('should have thrown');
          } catch (err) {
            err.message.should.equal(failedMsg);
            loggerWarn.callCount.should.equal(1);
            loggerWarn.args[0][0].should.contain(`status code ${statusCode}`);
            loggerWarn.args[0][0].should.not.contain('upstream detail');
          }
        });
      }

      it(`#${method} should return a sanitized error if Moonpay Swap answers 400 with an unknown error code`, async () => {
        server.externalServices.moonpaySwap.request = answer(400, upstreamError('INTERNAL_DEBUG_INFO'));
        try {
          await call();
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal(failedMsg);
          err.code.should.equal('BADREQUEST');
          should.not.exist(err.messageData);
        }
      });

      it(`#${method} should never resolve an error envelope, even with a 200`, async () => {
        server.externalServices.moonpaySwap.request = answer(200, upstreamError('INTERNAL_DEBUG_INFO'));
        try {
          await call();
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal(failedMsg);
          err.code.should.equal('BADREQUEST');
        }
      });

      it(`#${method} should return a sanitized error if Moonpay Swap answers 400 without an error envelope`, async () => {
        server.externalServices.moonpaySwap.request = answer(400, 'Bad Request: sender 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045');
        try {
          await call();
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal(failedMsg);
        }
      });
    }

    for (const method of ['moonpaySwapGetChainList', 'moonpaySwapGetTokenList', 'moonpaySwapGetPaths']) {
      for (const statusCode of [200, 400]) {
        it(`#${method} should not tell a swap error apart (${statusCode})`, async () => {
          const [, call, failedMsg] = calls.find(c => c[0] === method);
          server.externalServices.moonpaySwap.request = answer(statusCode, upstreamError('AMOUNT_TOO_LOW', { details: { minAmount: 1 } }));
          try {
            await call();
            should.fail('should have thrown');
          } catch (err) {
            err.message.should.equal(failedMsg);
            err.code.should.equal('BADREQUEST');
            should.not.exist(err.messageData);
          }
        });
      }
    }

    for (const method of ['moonpaySwapGetQuote', 'moonpaySwapGetAction']) {
      const call = () => calls.find(c => c[0] === method)[1]();

      const swapError = async () => {
        try {
          await call();
        } catch (err) {
          return err;
        }
        should.fail('should have thrown');
      };

      it(`#${method} should reject a 400 AMOUNT_TOO_LOW as MOONPAY_SWAP_ERROR with nothing but the code, our message and the limits`, async () => {
        server.externalServices.moonpaySwap.request = answer(400, upstreamError('AMOUNT_TOO_LOW', {
          details: { minAmount: 0.0005, maxAmount: '12.5', sender: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' }
        }));
        const err = await swapError();
        err.should.be.an.instanceOf(ClientError);
        JSON.parse(JSON.stringify(err)).should.deep.equal({
          name: 'MOONPAY_SWAP_ERROR',
          code: 'MOONPAY_SWAP_ERROR',
          message: 'The amount is below the minimum for this swap',
          messageData: { code: 'AMOUNT_TOO_LOW', minAmount: 0.0005, maxAmount: '12.5' }
        });
        loggerWarn.called.should.equal(false);
      });

      it(`#${method} should drop limits that are not amounts`, async () => {
        server.externalServices.moonpaySwap.request = answer(400, upstreamError('AMOUNT_TOO_HIGH', {
          details: { minAmount: { $gt: '' }, maxAmount: '<script>' }
        }));
        const err = await swapError();
        err.code.should.equal('MOONPAY_SWAP_ERROR');
        err.message.should.equal('The amount is above the maximum for this swap');
        err.messageData.should.deep.equal({ code: 'AMOUNT_TOO_HIGH' });
      });

      for (const code of ['NO_AVAILABLE_ROUTE', 'INSUFFICIENT_LIQUIDITY', 'UNSUPPORTED_NETWORK', 'UNSUPPORTED_NETWORK_PAIR', 'UNSUPPORTED_NETWORK_TOKEN_PAIR']) {
        it(`#${method} should reject a 400 ${code} as MOONPAY_SWAP_ERROR without the upstream message`, async () => {
          server.externalServices.moonpaySwap.request = answer(400, upstreamError(code));
          const err = await swapError();
          err.should.be.an.instanceOf(ClientError);
          err.code.should.equal('MOONPAY_SWAP_ERROR');
          err.messageData.should.deep.equal({ code });
          JSON.stringify(err).should.not.contain('upstream detail');
        });
      }

      it(`#${method} should reject a 200 carrying a swap error as MOONPAY_SWAP_ERROR`, async () => {
        server.externalServices.moonpaySwap.request = answer(200, upstreamError('AMOUNT_TOO_LOW', { details: { minAmount: 1 } }));
        const err = await swapError();
        err.code.should.equal('MOONPAY_SWAP_ERROR');
        err.messageData.should.deep.equal({ code: 'AMOUNT_TOO_LOW', minAmount: 1 });
      });

      it(`#${method} should not pass a known error code through if it is not a 400`, async () => {
        server.externalServices.moonpaySwap.request = answer(500, upstreamError('NO_AVAILABLE_ROUTE'));
        try {
          await call();
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.contain('Failed to get Moonpay Swap');
          err.code.should.equal('BADREQUEST');
        }
      });

      it(`#${method} should not pass prototype keys through as an error code`, async () => {
        server.externalServices.moonpaySwap.request = answer(400, upstreamError('constructor'));
        try {
          await call();
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.contain('Failed to get Moonpay Swap');
          err.code.should.equal('BADREQUEST');
        }
      });
    }
  });

  describe('#moonpaySwapGetPaths', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          srcChainId: 999000313,
          srcToken: '0x0000000000000000000000000000000000000000',
          dstChainId: 1,
          dstToken: '0x0000000000000000000000000000000000000000',
        }
      };
      server.externalServices.moonpaySwap.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      const data = await server.externalServices.moonpaySwap.moonpaySwapGetPaths(req);
      should.exist(data);
      spy.args[0][0].should.equal(
        'moonpaySwapApi1/getPaths?srcChainId=999000313&srcToken=0x0000000000000000000000000000000000000000&dstChainId=1&dstToken=0x0000000000000000000000000000000000000000'
      );
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.srcToken;

      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetPaths(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap\'s request missing arguments');
      }
    });
  });

  describe('#moonpaySwapGetQuote', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          srcChainId: 8453,
          srcToken: '0x0000000000000000000000000000000000000000',
          dstChainId: 8453,
          dstToken: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
          amount: '1000000000000000',
          swapDirection: 'exact-amount-in',
        }
      };
      server.externalServices.moonpaySwap.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      const data = await server.externalServices.moonpaySwap.moonpaySwapGetQuote(req);
      should.exist(data);
      spy.args[0][0].should.equal(
        'moonpaySwapApi1/getQuote?srcChainId=8453&srcToken=0x0000000000000000000000000000000000000000&dstChainId=8453&dstToken=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913&amount=1000000000000000&swapDirection=exact-amount-in'
      );
    });

    it('should not forward params that are not part of the quote request', async () => {
      req.body.foo = 'bar';
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetQuote(req);
      spy.args[0][0].should.not.contain('foo');
      spy.args[0][0].should.not.contain('env');
    });

    it('should not let the client set appFees', async () => {
      req.body.appFees = [{ bps: 50, receiverAddress: '0x123' }];
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetQuote(req);
      spy.args[0][0].should.not.contain('appFees');
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.amount;

      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap\'s request missing arguments');
      }
    });

    for (const [param, value] of [
      ['amount', '0'],
      ['amount', '-1'],
      ['amount', '1.5'],
      ['amount', '1e18'],
      ['swapDirection', 'exact-amount-sideways'],
      ['slippage', '-1'],
      ['slippage', '10001'],
    ]) {
      it(`should return error and not call Moonpay Swap if ${param} is ${value}`, async () => {
        req.body[param] = value;
        const spy = sandbox.spy(fakeRequest, 'get');
        try {
          await server.externalServices.moonpaySwap.moonpaySwapGetQuote(req);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Moonpay Swap\'s request has invalid arguments');
          spy.called.should.equal(false);
        }
      });
    }

    it('should return error if get returns error', async () => {
      const fakeRequest2 = {
        get: (_url, _opts, _cb) => { return _cb(new Error('Error')); },
      };

      server.externalServices.moonpaySwap.request = fakeRequest2;
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        loggerError.args[0][0].should.contain('Moonpay Swap request failed with error (');
        err.message.should.equal('Failed to get Moonpay Swap quote');
      }
    });

    it('should return error if Moonpay Swap is commented in config', async () => {
      config.moonpaySwap = undefined;
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetQuote(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap missing credentials');
      }
    });
  });

  describe('#moonpaySwapGetAction', () => {
    beforeEach(() => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          sender: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
          srcChainId: 8453,
          srcToken: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
          dstChainId: 42161,
          dstToken: '0x0000000000000000000000000000000000000000',
          amount: '5000000',
          swapDirection: 'exact-amount-in',
          slippage: 100,
        }
      };
      fakeRequest.get = (_url, _opts, _cb) => { return _cb(null, { statusCode: 200, body: { txId: '0xswap1', tx: { to: '0xrouter', data: '0x', value: '0' } } }); };
      server.externalServices.moonpaySwap.request = fakeRequest;
    });

    it('should work properly if req is OK', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      const data = await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
      should.exist(data);
      data.txId.should.equal('0xswap1');
      spy.args[0][0].should.contain('moonpaySwapApi1/getAction?actionType=swap-action&sender=0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045');
      spy.args[0][0].should.contain('&slippage=100');
    });

    it('should set a request timeout', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
      spy.args[0][1].timeout.should.equal(30000);
    });

    it('should not log wallet addresses when the request fails', async () => {
      server.externalServices.moonpaySwap.request = {
        get: (_url, _opts, cb) => { return cb(new Error('Error')); },
      };
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.args[0][0].should.contain('moonpaySwapApi1/getAction');
        loggerError.args[0][0].should.not.contain(req.body.sender);
        loggerError.args[0][0].should.not.contain('moonpaySwapApiKey1');
      }
    });

    it('should not log wallet addresses when the error message quotes the URL', async () => {
      server.externalServices.moonpaySwap.request = {
        get: (url, _opts, cb) => { return cb(new Error(`Invalid URI "${url}"`)); },
      };
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.args[0][0].should.contain('Invalid URI');
        loggerError.args[0][0].should.not.contain(req.body.sender);
      }
    });

    it('should not let the client set appFees', async () => {
      req.body.appFees = [{ bps: 50, receiverAddress: '0x123' }];
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
      spy.args[0][0].should.not.contain('appFees');
    });

    it('should return error and not call Moonpay Swap if the amount is invalid', async () => {
      req.body.amount = '0.5';
      const spy = sandbox.spy(fakeRequest, 'get');
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap\'s request has invalid arguments');
        spy.called.should.equal(false);
      }
    });

    it('should associate the swap with the wallet', async () => {
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
      const swap = await server.storage.fetchMoonpaySwap({ walletId: server.walletId, txId: '0xswap1' });
      should.exist(swap);
      swap.walletId.should.equal(server.walletId);
      swap.txId.should.equal('0xswap1');
      should.exist(swap.createdOn);
      should.not.exist(await server.storage.fetchMoonpaySwap({ walletId: 'other-wallet', txId: '0xswap1' }));
    });

    it('should work if the wallet gets the same swap again', async () => {
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
      req.body.env = 'sandbox';
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
      const count = await server.storage.db.collection('moonpay_swaps').countDocuments({ txId: '0xswap1' });
      count.should.equal(1);
    });

    it('should not take the swap away from the wallet if another wallet gets the same txId', async () => {
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
      req.body.env = 'sandbox';
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, 'other-wallet');
      should.exist(await server.storage.fetchMoonpaySwap({ walletId: server.walletId, txId: '0xswap1' }));
      should.exist(await server.storage.fetchMoonpaySwap({ walletId: 'other-wallet', txId: '0xswap1' }));
    });

    it('should not associate anything if Moonpay Swap answers with a swap error', async () => {
      server.externalServices.moonpaySwap.request = {
        get: (_url, _opts, cb) => { return cb(null, { statusCode: 400, body: { success: false, error: { code: 'AMOUNT_TOO_LOW', message: 'too low', txId: '0xswap1' }, txId: '0xswap1' } }); },
      };
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.code.should.equal('MOONPAY_SWAP_ERROR');
        err.messageData.should.deep.equal({ code: 'AMOUNT_TOO_LOW' });
      }
      const count = await server.storage.db.collection('moonpay_swaps').countDocuments({});
      count.should.equal(0);
    });

    it('should return a sanitized error if a 200 carries an error envelope', async () => {
      server.externalServices.moonpaySwap.request = {
        get: (_url, _opts, cb) => { return cb(null, { statusCode: 200, body: { success: false, error: { code: 'INTERNAL', message: 'upstream detail' } } }); },
      };
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap transaction');
      }
    });

    for (const txId of [undefined, '', 123, { $gt: '' }, 'a'.repeat(257)]) {
      it(`should return error if the transaction comes with txId ${JSON.stringify(txId)?.slice(0, 20)}`, async () => {
        server.externalServices.moonpaySwap.request = {
          get: (_url, _opts, cb) => { return cb(null, { statusCode: 200, body: { txId, tx: { to: '0xrouter' } } }); },
        };
        try {
          await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Failed to get Moonpay Swap transaction');
          const count = await server.storage.db.collection('moonpay_swaps').countDocuments({});
          count.should.equal(0);
        }
      });
    }

    it('should return error and not hand out the transaction if the swap can not be associated', async () => {
      sandbox.stub(server.storage, 'storeMoonpaySwap').rejects(new Error('db down'));
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap transaction');
        loggerError.callCount.should.equal(1);
      }
    });

    it('should return error and not call Moonpay Swap without a wallet', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, undefined);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap transaction');
        spy.called.should.equal(false);
      }
    });

    it('should always request a swap action', async () => {
      req.body.actionType = 'evm-calldata-tx';
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
      spy.args[0][0].should.contain('actionType=swap-action');
      spy.args[0][0].should.not.contain('evm-calldata-tx');
    });

    it('should forward recipient and returnDepositAddress', async () => {
      req.body.recipient = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
      req.body.returnDepositAddress = true;
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
      spy.args[0][0].should.contain('recipient=bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh');
      spy.args[0][0].should.contain('returnDepositAddress=true');
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.slippage;

      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap\'s request missing arguments');
      }
    });

    it('should return error and not leak the response if body is empty', async () => {
      const fakeRequest2 = {
        get: (_url, opts, cb) => { return cb(null, { statusCode: 200, body: undefined, request: { headers: opts.headers } }); },
      };

      server.externalServices.moonpaySwap.request = fakeRequest2;
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap did not return a transaction');
      }
    });
  });

  describe('#moonpaySwapGetStatus', () => {
    const upstreamStatus = (extra = {}) => ({
      txId: '0xswap1',
      status: 'pending',
      sender: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
      srcChainId: 8453,
      dstChainId: 42161,
      srcTxHash: '0xabc',
      dstTxHash: null,
      refundTxHash: null,
      estimatedSecondsRemaining: 30,
      usdValue: 12.5,
      org: { appId: 'bitpay' },
      actionRequest: { recipient: '0xrecipient', refundTo: '0xrefund' },
      actionResponse: { tx: { to: '0xrouter' } },
      srcTx: { txHash: '0xabc', toAddress: '0xrouter' },
      dstTx: null,
      bridgeDetails: { bridge: 'x' },
      ...extra
    });
    let statusBody;

    beforeEach(async () => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          txId: '0xswap1',
        }
      };
      statusBody = upstreamStatus();
      fakeRequest.get = (_url, _opts, _cb) => { return _cb(null, { statusCode: 200, body: statusBody }); };
      server.externalServices.moonpaySwap.request = fakeRequest;
      await server.storage.storeMoonpaySwap({ walletId: server.walletId, txId: '0xswap1' });
    });

    it('should return the status of a swap of the wallet by txId', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      const data = await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
      spy.args[0][0].should.equal('moonpaySwapApi1/getStatus?txId=0xswap1');
      data.should.deep.equal({
        txId: '0xswap1',
        status: 'pending',
        srcChainId: 8453,
        dstChainId: 42161,
        srcTxHash: '0xabc',
        dstTxHash: null,
        refundTxHash: null,
        estimatedSecondsRemaining: 30
      });
    });

    it('should not return the addresses nor the request of the swap', async () => {
      const data = await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
      for (const field of ['sender', 'actionRequest', 'actionResponse', 'srcTx', 'dstTx', 'usdValue', 'org', 'bridgeDetails']) {
        should.not.exist(data[field]);
      }
      JSON.stringify(data).should.not.contain('0xrecipient');
      JSON.stringify(data).should.not.contain('0xrefund');
    });

    it('should return the status of a swap the wallet got from getAction', async () => {
      fakeRequest.get = (_url, _opts, _cb) => { return _cb(null, { statusCode: 200, body: { txId: '0xswap2', tx: { to: '0xrouter' } } }); };
      await server.externalServices.moonpaySwap.moonpaySwapGetAction({
        headers: {},
        body: {
          env: 'sandbox',
          sender: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
          srcChainId: 8453,
          srcToken: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
          dstChainId: 42161,
          dstToken: '0x0000000000000000000000000000000000000000',
          amount: '5000000',
          swapDirection: 'exact-amount-in',
          slippage: 100,
        }
      }, server.walletId);
      fakeRequest.get = (_url, _opts, _cb) => { return _cb(null, { statusCode: 200, body: upstreamStatus({ txId: '0xswap2' }) }); };
      req.body.txId = '0xswap2';
      const data = await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
      data.txId.should.equal('0xswap2');
      data.status.should.equal('pending');
    });

    it('should return error and not call Moonpay Swap if the txId belongs to another wallet', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, 'other-wallet');
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap status');
        spy.called.should.equal(false);
      }
    });

    it('should return error and not call Moonpay Swap if the txId is unknown', async () => {
      req.body.txId = '0xunknown';
      const spy = sandbox.spy(fakeRequest, 'get');
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap status');
        spy.called.should.equal(false);
      }
    });

    it('should return error without a wallet', async () => {
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, undefined);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap status');
      }
    });

    it('should return the status of a swap of the wallet by txHash', async () => {
      delete req.body.txId;
      req.body.txHash = '0xabc';
      req.body.chainId = 8453;
      const spy = sandbox.spy(fakeRequest, 'get');
      const data = await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
      spy.args[0][0].should.equal('moonpaySwapApi1/getStatus?txHash=0xabc&chainId=8453');
      data.txId.should.equal('0xswap1');
      should.not.exist(data.actionRequest);
    });

    it('should return the same error as a failed request if the txHash is of a swap of another wallet', async () => {
      delete req.body.txId;
      req.body.txHash = '0xabc';
      req.body.chainId = 8453;
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, 'other-wallet');
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap status');
        JSON.stringify(err).should.not.contain('0xrecipient');
      }
    });

    it('should return error if the txHash is of a swap that was not made through BWS', async () => {
      delete req.body.txId;
      req.body.txHash = '0xforeign';
      statusBody = upstreamStatus({ txId: '0xforeignSwap' });
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap status');
      }
    });

    it('should return error if the status found by txHash has no txId', async () => {
      delete req.body.txId;
      req.body.txHash = '0xabc';
      statusBody = upstreamStatus({ txId: undefined });
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap status');
      }
    });

    it('should not let a txId of the wallet vouch for the txHash of another swap', async () => {
      req.body.txHash = '0xvictim';
      req.body.chainId = 1;
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
      spy.args[0][0].should.equal('moonpaySwapApi1/getStatus?txId=0xswap1');
    });

    it('should return error if Moonpay Swap answers a txId lookup with another swap', async () => {
      statusBody = upstreamStatus({ txId: '0xvictimSwap' });
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap status');
      }
    });

    it('should return a sanitized error if a 200 carries an error envelope', async () => {
      statusBody = { txId: '0xswap1', success: false, error: { code: 'AMOUNT_TOO_LOW', message: 'upstream detail' } };
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap status');
        err.code.should.equal('BADREQUEST');
      }
    });

    it('should return error if the response has no status', async () => {
      statusBody = { txId: '0xswap1' };
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap did not return a status');
      }
    });

    for (const statusCode of [400, 404, 429, 500]) {
      it(`should return a sanitized error if Moonpay Swap answers ${statusCode} with a body`, async () => {
        fakeRequest.get = (_url, _opts, _cb) => {
          return _cb(null, { statusCode, body: { success: false, error: { code: 'AMOUNT_TOO_LOW', message: 'upstream detail' } } });
        };
        try {
          await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Failed to get Moonpay Swap status');
        }
      });
    }

    for (const [param, value] of [
      ['txId', { $gt: '' }],
      ['txId', ['0xswap1']],
      ['txId', 123],
      ['txId', 'a'.repeat(257)],
      ['txHash', { $gt: '' }],
      ['txHash', 123],
    ] as [string, any][]) {
      it(`should return error and not call Moonpay Swap if ${param} is ${JSON.stringify(value).slice(0, 20)}`, async () => {
        delete req.body.txId;
        req.body[param] = value;
        const spy = sandbox.spy(fakeRequest, 'get');
        try {
          await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Moonpay Swap\'s request has invalid arguments');
          spy.called.should.equal(false);
        }
      });
    }

    it('should return error if it does not have any of the required parameters', async () => {
      delete req.body.txId;

      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap\'s request missing arguments');
      }
    });
  });

  describe('#moonpaySwapRegisterTxs', () => {
    beforeEach(async () => {
      req = {
        headers: {},
        body: {
          env: 'sandbox',
          txId: '0xdef',
          txHash: 'abc123',
        }
      };
      server.externalServices.moonpaySwap.request = fakeRequest;
      await server.storage.storeMoonpaySwap({ walletId: server.walletId, txId: '0xdef' });
    });

    it('should post the transaction to register', async () => {
      const spy = sandbox.spy(fakeRequest, 'post');
      const data = await server.externalServices.moonpaySwap.moonpaySwapRegisterTxs(req, server.walletId);
      should.exist(data);
      spy.args[0][0].should.equal('moonpaySwapApi1/registerTxs');
      spy.args[0][1].body.should.deep.equal([{ txId: '0xdef', txHash: 'abc123' }]);
      loggerWarn.called.should.equal(false);
    });

    it('should return error and not call Moonpay Swap if the swap belongs to another wallet', async () => {
      const spy = sandbox.spy(fakeRequest, 'post');
      try {
        await server.externalServices.moonpaySwap.moonpaySwapRegisterTxs(req, 'other-wallet');
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to register Moonpay Swap transaction');
        spy.called.should.equal(false);
      }
    });

    it('should return error and not call Moonpay Swap if the swap is unknown', async () => {
      req.body.txId = '0xunknown';
      const spy = sandbox.spy(fakeRequest, 'post');
      try {
        await server.externalServices.moonpaySwap.moonpaySwapRegisterTxs(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to register Moonpay Swap transaction');
        spy.called.should.equal(false);
      }
    });

    for (const [param, value] of [
      ['txId', { $gt: '' }],
      ['txId', 123],
      ['txHash', { $gt: '' }],
      ['txHash', 'a'.repeat(257)],
    ] as [string, any][]) {
      it(`should return error and not call Moonpay Swap if ${param} is ${JSON.stringify(value).slice(0, 20)}`, async () => {
        req.body[param] = value;
        const spy = sandbox.spy(fakeRequest, 'post');
        try {
          await server.externalServices.moonpaySwap.moonpaySwapRegisterTxs(req, server.walletId);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Moonpay Swap\'s request has invalid arguments');
          spy.called.should.equal(false);
        }
      });
    }

    it('should return error if Moonpay Swap does not accept the registration', async () => {
      server.externalServices.moonpaySwap.request = {
        post: (_url, _opts, cb) => { return cb(null, { statusCode: 200, body: [{ success: false, error: 'Transaction not found' }] }); },
      };
      try {
        await server.externalServices.moonpaySwap.moonpaySwapRegisterTxs(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to register Moonpay Swap transaction');
      }
    });

    for (const statusCode of [429, 500]) {
      it(`should return a sanitized error if Moonpay Swap answers ${statusCode} with a body`, async () => {
        server.externalServices.moonpaySwap.request = {
          post: (_url, _opts, cb) => { return cb(null, { statusCode, body: [{ success: true }] }); },
        };
        try {
          await server.externalServices.moonpaySwap.moonpaySwapRegisterTxs(req, server.walletId);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Failed to register Moonpay Swap transaction');
        }
      });
    }

    it('should return error if there is some missing arguments', async () => {
      delete req.body.txHash;

      try {
        await server.externalServices.moonpaySwap.moonpaySwapRegisterTxs(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap\'s request missing arguments');
      }
    });

    it('should return error if post returns error', async () => {
      const fakeRequest2 = {
        post: (_url, _opts, _cb) => { return _cb(new Error('Error')); },
      };

      server.externalServices.moonpaySwap.request = fakeRequest2;
      try {
        await server.externalServices.moonpaySwap.moonpaySwapRegisterTxs(req, server.walletId);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.callCount.should.equal(1);
        err.message.should.equal('Failed to register Moonpay Swap transaction');
      }
    });
  });
});
