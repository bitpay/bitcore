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
      ['moonpaySwapGetAction', () => server.externalServices.moonpaySwap.moonpaySwapGetAction({ headers: {}, body: actionBody() }), 'Failed to get Moonpay Swap transaction'],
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
          const [, call, failedMsg] = calls.find(c => c[0] === method)!;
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
      const call = () => calls.find(c => c[0] === method)![1]();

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
      const data = await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
      should.exist(data);
      data.txId.should.equal('0xswap1');
      spy.args[0][0].should.contain('moonpaySwapApi1/getAction?actionType=swap-action&sender=0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045');
      spy.args[0][0].should.contain('&slippage=100');
    });

    it('should set a request timeout', async () => {
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
      spy.args[0][1].timeout.should.equal(30000);
    });

    it('should not log wallet addresses when the request fails', async () => {
      server.externalServices.moonpaySwap.request = {
        get: (_url, _opts, cb) => { return cb(new Error('Error')); },
      };
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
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
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
        should.fail('should have thrown');
      } catch (err) {
        loggerError.args[0][0].should.contain('Invalid URI');
        loggerError.args[0][0].should.not.contain(req.body.sender);
      }
    });

    it('should not let the client set appFees', async () => {
      req.body.appFees = [{ bps: 50, receiverAddress: '0x123' }];
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
      spy.args[0][0].should.not.contain('appFees');
    });

    describe('app fee', () => {
      const receiverAddress = '0x1234567890abcdef1234567890ABCDEF12345678';
      const getAppFees = url => {
        const value = new URL(url, 'http://moonpaySwap').searchParams.get('appFees');
        return value === null ? null : JSON.parse(value);
      };

      it('should send the app fee from the config', async () => {
        config.moonpaySwap.appFee = { bps: 100, receiverAddress };
        const spy = sandbox.spy(fakeRequest, 'get');
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
        getAppFees(spy.args[0][0]).should.deep.equal([{ bps: 100, receiverAddress }]);
        spy.args[0][0].should.contain('&slippage=100');
      });

      it('should send the config app fee instead of the one the client sends', async () => {
        config.moonpaySwap.appFee = { bps: 100, receiverAddress };
        req.body.appFees = [{ bps: 0, receiverAddress: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' }];
        const spy = sandbox.spy(fakeRequest, 'get');
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
        getAppFees(spy.args[0][0]).should.deep.equal([{ bps: 100, receiverAddress }]);
      });

      it('should not send an app fee if the config has none', async () => {
        delete config.moonpaySwap.appFee;
        const spy = sandbox.spy(fakeRequest, 'get');
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
        spy.args[0][0].should.not.contain('appFees');
        loggerWarn.called.should.equal(false);
      });

      it('should not send an app fee if the receiver address is unset', async () => {
        config.moonpaySwap.appFee = { bps: 100, receiverAddress: '' };
        const spy = sandbox.spy(fakeRequest, 'get');
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
        spy.args[0][0].should.not.contain('appFees');
        loggerWarn.called.should.equal(false);
      });

      const misconfigured = [
        ['the receiver address is not an EVM address', { bps: 100, receiverAddress: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' }],
        ['the receiver address is the example placeholder', { bps: 100, receiverAddress: '0x_fee_receiver_address_here' }],
        ['bps is missing', { receiverAddress }],
        ['bps is a string', { bps: '100', receiverAddress }],
        ['bps is not an integer', { bps: 1.5, receiverAddress }],
        ['bps is zero', { bps: 0, receiverAddress }],
        ['bps is above 100%', { bps: 10001, receiverAddress }]
      ];
      for (const [reason, appFee] of misconfigured) {
        it(`should not send an app fee and warn if ${reason}`, async () => {
          config.moonpaySwap.appFee = appFee;
          const spy = sandbox.spy(fakeRequest, 'get');
          const data = await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
          data.txId.should.equal('0xswap1');
          spy.args[0][0].should.not.contain('appFees');
          loggerWarn.args[0][0].should.equal('Moonpay Swap app fee is misconfigured and was not sent');
        });
      }

      it('should send the app fee from the config on a quote', async () => {
        config.moonpaySwap.appFee = { bps: 100, receiverAddress };
        const spy = sandbox.spy(fakeRequest, 'get');
        await server.externalServices.moonpaySwap.moonpaySwapGetQuote(req);
        spy.args[0][0].should.contain('/getQuote?');
        getAppFees(spy.args[0][0]).should.deep.equal([{ bps: 100, receiverAddress }]);
      });

      it('should send the config app fee instead of the one the client sends on a quote', async () => {
        config.moonpaySwap.appFee = { bps: 100, receiverAddress };
        req.body.appFees = [{ bps: 0, receiverAddress: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' }];
        const spy = sandbox.spy(fakeRequest, 'get');
        await server.externalServices.moonpaySwap.moonpaySwapGetQuote(req);
        getAppFees(spy.args[0][0]).should.deep.equal([{ bps: 100, receiverAddress }]);
      });

      it('should quote and act with the same app fee', async () => {
        config.moonpaySwap.appFee = { bps: 100, receiverAddress };
        const spy = sandbox.spy(fakeRequest, 'get');
        await server.externalServices.moonpaySwap.moonpaySwapGetQuote(req);
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
        getAppFees(spy.args[0][0]).should.deep.equal(getAppFees(spy.args[1][0]));
      });

      it('should not send an app fee on a quote and warn if the config is misconfigured', async () => {
        config.moonpaySwap.appFee = { bps: 0, receiverAddress };
        const spy = sandbox.spy(fakeRequest, 'get');
        await server.externalServices.moonpaySwap.moonpaySwapGetQuote(req);
        spy.args[0][0].should.not.contain('appFees');
        loggerWarn.args[0][0].should.equal('Moonpay Swap app fee is misconfigured and was not sent');
      });
    });

    it('should return error and not call Moonpay Swap if the amount is invalid', async () => {
      req.body.amount = '0.5';
      const spy = sandbox.spy(fakeRequest, 'get');
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap\'s request has invalid arguments');
        spy.called.should.equal(false);
      }
    });

    it('should reject a swap error as MOONPAY_SWAP_ERROR', async () => {
      server.externalServices.moonpaySwap.request = {
        get: (_url, _opts, cb) => { return cb(null, { statusCode: 400, body: { success: false, error: { code: 'AMOUNT_TOO_LOW', message: 'too low' } } }); },
      };
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
        should.fail('should have thrown');
      } catch (err) {
        err.code.should.equal('MOONPAY_SWAP_ERROR');
        err.messageData.should.deep.equal({ code: 'AMOUNT_TOO_LOW' });
      }
    });

    it('should return a sanitized error if a 200 carries an error envelope', async () => {
      server.externalServices.moonpaySwap.request = {
        get: (_url, _opts, cb) => { return cb(null, { statusCode: 200, body: { success: false, error: { code: 'INTERNAL', message: 'upstream detail' } } }); },
      };
      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Failed to get Moonpay Swap transaction');
      }
    });

    it('should always request a swap action', async () => {
      req.body.actionType = 'evm-calldata-tx';
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
      spy.args[0][0].should.contain('actionType=swap-action');
      spy.args[0][0].should.not.contain('evm-calldata-tx');
    });

    it('should forward recipient and returnDepositAddress', async () => {
      req.body.recipient = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
      req.body.returnDepositAddress = true;
      const spy = sandbox.spy(fakeRequest, 'get');
      await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
      spy.args[0][0].should.contain('recipient=bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh');
      spy.args[0][0].should.contain('returnDepositAddress=true');
    });

    it('should return error if there is some missing arguments', async () => {
      delete req.body.slippage;

      try {
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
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
        await server.externalServices.moonpaySwap.moonpaySwapGetAction(req);
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('Moonpay Swap did not return a transaction');
      }
    });
  });

  describe('swap ownership', () => {
    const SENDER = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
    const RECIPIENT = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
    const SOL_ADDRESS = '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV';
    const upstreamStatus = (extra = {}) => ({
      txId: '0xswap1',
      status: 'pending',
      sender: SENDER,
      srcChainId: 8453,
      dstChainId: 999000313,
      srcTxHash: '0xabc',
      dstTxHash: null,
      refundTxHash: null,
      estimatedSecondsRemaining: 30,
      usdValue: 12.5,
      org: { appId: 'bitpay' },
      actionRequest: { sender: SENDER, recipient: RECIPIENT, refundTo: SENDER },
      actionResponse: { tx: { to: '0xrouter' } },
      srcTx: { txHash: '0xabc', toAddress: '0xrouter' },
      dstTx: null,
      bridgeDetails: { bridge: 'x' },
      ...extra
    });
    const trimmed = {
      txId: '0xswap1',
      status: 'pending',
      srcChainId: 8453,
      dstChainId: 999000313,
      srcTxHash: '0xabc',
      dstTxHash: null,
      refundTxHash: null,
      estimatedSecondsRemaining: 30
    };
    // BWS stores an address like this when it creates it for a wallet. EVM ones are checksummed
    const giveAddress = (walletId, address, coin) =>
      server.storage.db.collection('addresses').insertOne({ walletId, address, coin, chain: coin });
    let statusBody;
    let getSpy: sinon.SinonSpy;
    let postSpy: sinon.SinonSpy;

    const expectRejected = async (call: () => Promise<any>, message: string) => {
      try {
        await call();
      } catch (err) {
        err.message.should.equal(message);
        err.code.should.equal('BADREQUEST');
        JSON.stringify(err).should.not.contain(RECIPIENT);
        return;
      }
      should.fail('should have thrown');
    };

    beforeEach(() => {
      statusBody = upstreamStatus();
      fakeRequest.get = (_url, _opts, _cb) => { return _cb(null, { statusCode: 200, body: statusBody }); };
      getSpy = sandbox.spy(fakeRequest, 'get');
      postSpy = sandbox.spy(fakeRequest, 'post');
      server.externalServices.moonpaySwap.request = fakeRequest;
    });

    describe('#moonpaySwapGetStatus', () => {
      const getStatus = (walletId = server.walletId) => server.externalServices.moonpaySwap.moonpaySwapGetStatus(req, walletId);
      const failedMsg = 'Failed to get Moonpay Swap status';

      beforeEach(() => {
        req = { headers: {}, body: { env: 'sandbox', txId: '0xswap1' } };
      });

      it('should return the trimmed status to the wallet of the sender', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        const data = await getStatus();
        getSpy.args[0][0].should.equal('moonpaySwapApi1/getStatus?txId=0xswap1');
        data.should.deep.equal(trimmed);
      });

      it('should return the status to the wallet of the recipient', async () => {
        await giveAddress(server.walletId, RECIPIENT, 'btc');
        const data = await getStatus();
        data.should.deep.equal(trimmed);
      });

      it('should return the status to a wallet that owns an address created through BWS', async () => {
        const address = await util.promisify(server.createAddress).bind(server)({});
        statusBody = upstreamStatus({ sender: 'someone', actionRequest: { sender: 'someone', recipient: address.address, refundTo: 'someone' } });
        const data = await getStatus();
        data.should.deep.equal(trimmed);
      });

      for (const field of ['sender', 'refundTo', 'recipient']) {
        it(`should return the status if only actionRequest.${field} belongs to the wallet`, async () => {
          await giveAddress(server.walletId, SOL_ADDRESS, 'sol');
          statusBody = upstreamStatus({ sender: undefined, actionRequest: { [field]: SOL_ADDRESS } });
          const data = await getStatus();
          data.should.deep.equal(trimmed);
        });
      }

      it('should return the status if only the top level sender belongs to the wallet', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        statusBody = upstreamStatus({ actionRequest: undefined });
        const data = await getStatus();
        data.should.deep.equal(trimmed);
      });

      for (const [name, variant] of [['lowercase', SENDER.toLowerCase()], ['uppercase', '0x' + SENDER.slice(2).toUpperCase()]]) {
        it(`should match an EVM address answered in ${name}`, async () => {
          await giveAddress(server.walletId, SENDER, 'eth');
          statusBody = upstreamStatus({ sender: variant, actionRequest: { sender: variant, recipient: RECIPIENT, refundTo: variant } });
          const data = await getStatus();
          data.should.deep.equal(trimmed);
        });
      }

      it('should match an EVM address stored in lowercase', async () => {
        await giveAddress(server.walletId, SENDER.toLowerCase(), 'eth');
        const data = await getStatus();
        data.should.deep.equal(trimmed);
      });

      it('should not match a non EVM address in another case', async () => {
        await giveAddress(server.walletId, SOL_ADDRESS, 'sol');
        statusBody = upstreamStatus({ sender: SOL_ADDRESS.toLowerCase(), actionRequest: { sender: SOL_ADDRESS.toUpperCase() } });
        await expectRejected(() => getStatus(), failedMsg);
      });

      it('should not return the addresses nor the request of the swap to its owner', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        const data = await getStatus();
        for (const field of ['sender', 'actionRequest', 'actionResponse', 'srcTx', 'dstTx', 'usdValue', 'org', 'bridgeDetails']) {
          should.not.exist(data[field]);
        }
        JSON.stringify(data).should.not.contain(RECIPIENT);
        JSON.stringify(data).should.not.contain(SENDER);
      });

      it('should return the same error as a failed request to a wallet that owns no address of the swap', async () => {
        await giveAddress(server.walletId, '0x1111111111111111111111111111111111111111', 'eth');
        await giveAddress('other-wallet', SENDER, 'eth');
        await expectRejected(() => getStatus(), failedMsg);
        getSpy.callCount.should.equal(1);
      });

      it('should return error without a wallet', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        await expectRejected(() => getStatus(null), failedMsg);
      });

      for (const [name, extra] of [
        ['no addresses', { sender: undefined, actionRequest: undefined }],
        ['empty addresses', { sender: '', actionRequest: { sender: '', recipient: null, refundTo: undefined } }],
        ['addresses that are not strings', { sender: { $ne: null }, actionRequest: { sender: ['x'], recipient: 123, refundTo: { $gt: '' } } }],
        ['an actionRequest that is not an object', { sender: 42, actionRequest: 'recipient' }],
        ['addresses that are too long', { sender: 'a'.repeat(257), actionRequest: {} }],
      ] as [string, any][]) {
        it(`should return error and not query the addresses if the status has ${name}`, async () => {
          await giveAddress(server.walletId, SENDER, 'eth');
          const spy = sandbox.spy(server.storage, 'fetchAddressesByWalletId');
          statusBody = upstreamStatus(extra);
          await expectRejected(() => getStatus(), failedMsg);
          spy.called.should.equal(false);
        });
      }

      it('should only query the addresses with strings', async () => {
        await giveAddress(server.walletId, RECIPIENT, 'btc');
        const spy = sandbox.spy(server.storage, 'fetchAddressesByWalletId');
        statusBody = upstreamStatus({ sender: { $ne: null }, actionRequest: { sender: 123, recipient: RECIPIENT, refundTo: SENDER.toLowerCase() } });
        await getStatus();
        spy.args[0][0].should.equal(server.walletId);
        spy.args[0][1].should.have.members([SENDER.toLowerCase(), SENDER, RECIPIENT]);
        spy.args[0][1].length.should.equal(3);
        spy.args[0][1].every(a => typeof a === 'string').should.equal(true);
      });

      it('should return error if the addresses can not be checked', async () => {
        sandbox.stub(server.storage, 'fetchAddressesByWalletId').callsArgWith(2, new Error('db down'));
        await expectRejected(() => getStatus(), failedMsg);
        loggerError.callCount.should.equal(1);
      });

      it('should return the status of a swap of the wallet by txHash', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        req.body = { env: 'sandbox', txHash: '0xabc', chainId: 8453 };
        const data = await getStatus();
        getSpy.args[0][0].should.equal('moonpaySwapApi1/getStatus?txHash=0xabc&chainId=8453');
        data.should.deep.equal(trimmed);
      });

      it('should return error if the txHash is of a swap of another wallet', async () => {
        await giveAddress('other-wallet', SENDER, 'eth');
        req.body = { env: 'sandbox', txHash: '0xabc', chainId: 8453 };
        await expectRejected(() => getStatus(), failedMsg);
      });

      it('should only send the txId when a txHash comes with it', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        req.body.txHash = '0xvictim';
        req.body.chainId = 1;
        await getStatus();
        getSpy.args[0][0].should.equal('moonpaySwapApi1/getStatus?txId=0xswap1');
      });

      it('should return error if Moonpay Swap answers a txId lookup with another swap', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        statusBody = upstreamStatus({ txId: '0xotherSwap' });
        await expectRejected(() => getStatus(), failedMsg);
      });

      it('should return a sanitized error if a 200 carries an error envelope', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        statusBody = { txId: '0xswap1', sender: SENDER, success: false, error: { code: 'AMOUNT_TOO_LOW', message: 'upstream detail' } };
        await expectRejected(() => getStatus(), failedMsg);
      });

      it('should return error if the response has no status', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        statusBody = upstreamStatus({ status: undefined });
        await expectRejected(() => getStatus(), 'Moonpay Swap did not return a status');
      });

      it('should return error if the response is empty', async () => {
        statusBody = undefined;
        await expectRejected(() => getStatus(), failedMsg);
      });

      for (const statusCode of [400, 404, 429, 500]) {
        it(`should return a sanitized error if Moonpay Swap answers ${statusCode} with a body`, async () => {
          await giveAddress(server.walletId, SENDER, 'eth');
          fakeRequest.get = (_url, _opts, _cb) => {
            return _cb(null, { statusCode, body: { success: false, error: { code: 'AMOUNT_TOO_LOW', message: 'upstream detail' } } });
          };
          await expectRejected(() => getStatus(), failedMsg);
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
          await expectRejected(() => getStatus(), 'Moonpay Swap\'s request has invalid arguments');
          getSpy.called.should.equal(false);
        });
      }

      it('should return error if it does not have any of the required parameters', async () => {
        delete req.body.txId;
        await expectRejected(() => getStatus(), 'Moonpay Swap\'s request missing arguments');
      });
    });

    describe('#moonpaySwapRegisterTxs', () => {
      const register = (walletId = server.walletId) => server.externalServices.moonpaySwap.moonpaySwapRegisterTxs(req, walletId);
      const failedMsg = 'Failed to register Moonpay Swap transaction';

      beforeEach(() => {
        req = { headers: {}, body: { env: 'sandbox', txId: '0xswap1', txHash: 'abc123' } };
      });

      it('should look the swap up and then post the transaction of the wallet of the sender', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        const data = await register();
        data.should.deep.equal([{ success: true }]);
        getSpy.args[0][0].should.equal('moonpaySwapApi1/getStatus?txId=0xswap1');
        postSpy.args[0][0].should.equal('moonpaySwapApi1/registerTxs');
        postSpy.args[0][1].body.should.deep.equal([{ txId: '0xswap1', txHash: 'abc123' }]);
        getSpy.calledBefore(postSpy).should.equal(true);
        loggerWarn.called.should.equal(false);
      });

      it('should post the transaction of the wallet of the recipient', async () => {
        await giveAddress(server.walletId, RECIPIENT, 'btc');
        await register();
        postSpy.callCount.should.equal(1);
      });

      it('should match an EVM address answered in lowercase', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        statusBody = upstreamStatus({ sender: SENDER.toLowerCase(), actionRequest: { sender: SENDER.toLowerCase() } });
        await register();
        postSpy.callCount.should.equal(1);
      });

      it('should return error and never post if the wallet owns no address of the swap', async () => {
        await giveAddress('other-wallet', SENDER, 'eth');
        await expectRejected(() => register(), failedMsg);
        getSpy.callCount.should.equal(1);
        postSpy.called.should.equal(false);
      });

      it('should return error and never post if the status has no addresses', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        statusBody = upstreamStatus({ sender: undefined, actionRequest: undefined });
        await expectRejected(() => register(), failedMsg);
        postSpy.called.should.equal(false);
      });

      it('should return error and never post if Moonpay Swap answers the lookup with another swap', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        statusBody = upstreamStatus({ txId: '0xotherSwap' });
        await expectRejected(() => register(), failedMsg);
        postSpy.called.should.equal(false);
      });

      for (const statusCode of [404, 429, 500]) {
        it(`should return error and never post if the lookup answers ${statusCode}`, async () => {
          await giveAddress(server.walletId, SENDER, 'eth');
          fakeRequest.get = (_url, _opts, _cb) => { return _cb(null, { statusCode, body: upstreamStatus() }); };
          await expectRejected(() => register(), failedMsg);
          postSpy.called.should.equal(false);
        });
      }

      it('should return error and never post without a wallet', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        await expectRejected(() => register(null), failedMsg);
        postSpy.called.should.equal(false);
      });

      for (const [param, value] of [
        ['txId', { $gt: '' }],
        ['txId', 123],
        ['txHash', { $gt: '' }],
        ['txHash', 'a'.repeat(257)],
      ] as [string, any][]) {
        it(`should return error and not call Moonpay Swap if ${param} is ${JSON.stringify(value).slice(0, 20)}`, async () => {
          req.body[param] = value;
          await expectRejected(() => register(), 'Moonpay Swap\'s request has invalid arguments');
          getSpy.called.should.equal(false);
          postSpy.called.should.equal(false);
        });
      }

      it('should return error if Moonpay Swap does not accept the registration', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        fakeRequest.post = (_url, _opts, cb) => { return cb(null, { statusCode: 200, body: [{ success: false, error: 'Transaction not found' }] }); };
        await expectRejected(() => register(), failedMsg);
      });

      for (const statusCode of [429, 500]) {
        it(`should return a sanitized error if the registration answers ${statusCode} with a body`, async () => {
          await giveAddress(server.walletId, SENDER, 'eth');
          fakeRequest.post = (_url, _opts, cb) => { return cb(null, { statusCode, body: [{ success: true }] }); };
          await expectRejected(() => register(), failedMsg);
        });
      }

      it('should return error if there is some missing arguments', async () => {
        delete req.body.txHash;
        await expectRejected(() => register(), 'Moonpay Swap\'s request missing arguments');
      });

      it('should return error if post returns error', async () => {
        await giveAddress(server.walletId, SENDER, 'eth');
        fakeRequest.post = (_url, _opts, _cb) => { return _cb(new Error('Error')); };
        await expectRejected(() => register(), failedMsg);
        loggerError.callCount.should.equal(1);
      });
    });
  });
});
