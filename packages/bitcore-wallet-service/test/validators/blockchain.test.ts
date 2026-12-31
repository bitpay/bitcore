'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import express from 'express';
import sinon from 'sinon';
import { ClientError } from '../../src/lib/errors/clienterror';
import { Errors } from '../../src/lib/errors/errordefinitions';
import { registerBlockchainRoutes } from '../../src/lib/routes/blockchain';
import { createRouteHelpers } from '../../src/lib/routes/context';
import { ApiErrorHelper } from '../../src/lib/routes/helpers/error';
import { WalletService } from '../../src/lib/server';
import {
  parseEstimateGas,
  parseFeeLevelsQuery,
  parseFeeLevelsV1Query,
  parseMultisigContractInfo,
  parseMultisigInstantiationInfo,
  parseNonceRequest,
  parsePriorityFeeQuery,
  parseTokenAllowance,
  parseTokenContractInfo
} from '../../src/lib/validators/blockchain';
import type { ParseResult } from '../../src/lib/validators/helpers';

const should = chai.should();

function dataOf<T>(result: ParseResult<T>): T {
  if (!result.success) throw new Error(result.error.message);
  return result.data;
}

function messageOf(result: ParseResult<unknown>): string {
  if (result.success) throw new Error('Expected validation to fail');
  result.error.should.be.instanceOf(ClientError);
  result.error.code.should.equal('BADREQUEST');
  return result.error.message;
}

const MISSING_PRIORITY_FEE_PARAMS = 'Missing required query parameter(s)';
const INVALID_PERCENTILE = 'percentile must be a number between 0 and 100';
const ALLOWANCE_MISSING = 'getTokenAllowance request missing arguments';
const NOT_STRINGS = [1, true, ['x'], { $ne: null }];

const allowance = { chain: 'eth', network: 'mainnet', tokenAddress: '0xtoken', ownerAddress: '0xowner', spenderAddress: '0xspender' };
const instantiation = { sender: '0xsender', txId: '0xtx', coin: 'eth', network: 'livenet' };
const multisigInfo = { multisigContractAddress: '0xmultisig', coin: 'eth', network: 'livenet' };
const tokenInfo = { tokenAddress: '0xtoken', chain: 'eth', network: 'livenet' };
const gas = { chain: 'eth', network: 'livenet', from: '0xfrom', to: '0xto', value: '1000', data: '0xabcdef' };

describe('Blockchain route validators', function() {
  describe('fee level queries', function() {
    it('should accept string and empty parameters', function() {
      dataOf(parseFeeLevelsV1Query({})).should.deep.equal({});
      dataOf(parseFeeLevelsV1Query({ network: '' })).should.deep.equal({});
      const query = { coin: 'btc', chain: 'btc', network: 'livenet', txType: '2' };
      dataOf(parseFeeLevelsQuery(query)).should.deep.equal(query);
    });

    for (const value of [['livenet', 'testnet'], { a: 'livenet' }]) {
      it(`should reject network=${JSON.stringify(value)} on both versions`, function() {
        messageOf(parseFeeLevelsV1Query({ network: value })).should.equal('Invalid network');
        messageOf(parseFeeLevelsQuery({ network: value })).should.equal('Invalid network');
      });
    }

    for (const field of ['coin', 'chain', 'txType']) {
      it(`should reject a repeated or nested ${field}`, function() {
        messageOf(parseFeeLevelsQuery({ [field]: ['a', 'b'] })).should.equal(`Invalid ${field}`);
        messageOf(parseFeeLevelsQuery({ [field]: { a: 'b' } })).should.equal(`Invalid ${field}`);
      });
    }
  });

  describe('parsePriorityFeeQuery', function() {
    it('should accept a chain and network, with or without a percentile', function() {
      dataOf(parsePriorityFeeQuery({ chain: 'eth', network: 'livenet' }));
      for (const percentile of ['0', '0.5', '25', '100', '']) {
        const opts = dataOf(parsePriorityFeeQuery({ chain: 'eth', network: 'livenet', percentile }));
        chai.expect(opts.percentile).to.equal(percentile ? Number(percentile) : undefined);
      }
    });

    for (const query of [{}, { chain: 'eth' }, { network: 'livenet' }, { chain: '', network: 'livenet' }, { chain: 'eth', network: '' }]) {
      it(`should keep the missing-parameter error for ${JSON.stringify(query)}`, function() {
        messageOf(parsePriorityFeeQuery(query)).should.equal(MISSING_PRIORITY_FEE_PARAMS);
      });
    }

    it('should reject a repeated or nested chain or network', function() {
      messageOf(parsePriorityFeeQuery({ chain: ['eth', 'eth'], network: 'livenet' })).should.equal('Invalid chain');
      messageOf(parsePriorityFeeQuery({ chain: 'eth', network: { a: 'livenet' } })).should.equal('Invalid network');
    });

    for (const percentile of ['abc', '-1', '100.5', '101', 'Infinity', ['50'], ['50', '60'], { a: '50' }]) {
      it(`should keep the percentile error for ${JSON.stringify(percentile)}`, function() {
        messageOf(parsePriorityFeeQuery({ chain: 'eth', network: 'livenet', percentile })).should.equal(INVALID_PERCENTILE);
      });
    }

    it('should check the chain and network before the percentile', function() {
      messageOf(parsePriorityFeeQuery({ percentile: 'abc' })).should.equal(MISSING_PRIORITY_FEE_PARAMS);
    });
  });

  describe('parseEstimateGas', function() {
    it('should preserve nulls and multisend data while omitting unknown fields', function() {
      const body = {
        ...gas,
        coin: null,
        value: 1000,
        to: null,
        data: { type: 'MULTISEND', method: 'sendEth', addresses: '0x', amounts: '0x' },
        gasPrice: '20'
      };
      const input = { ...body, extra: true, data: { ...body.data, extra: true } };
      dataOf(parseEstimateGas(input)).should.deep.equal(body);
      input.data.extra.should.equal(true);
      dataOf(parseEstimateGas({}));
    });

    it('should reject malformed multisend data and gas prices', function() {
      messageOf(parseEstimateGas({ ...gas, data: { type: 'MULTISEND' } })).should.contain('data');
      messageOf(parseEstimateGas({ ...gas, gasPrice: {} })).should.equal('Invalid gasPrice');
    });

    for (const field of ['chain', 'coin', 'network', 'from', 'to']) {
      for (const value of NOT_STRINGS) {
        it(`should reject ${field}=${JSON.stringify(value)}`, function() {
          messageOf(parseEstimateGas({ ...gas, [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }

    for (const value of [true, ['1'], { $gt: 0 }]) {
      it(`should reject value=${JSON.stringify(value)}`, function() {
        messageOf(parseEstimateGas({ ...gas, value })).should.equal('Invalid value');
      });
    }

    it('should reject a body that is not an object', function() {
      for (const body of [undefined, null, 'gas', ['gas']]) {
        should.exist(messageOf(parseEstimateGas(body)));
      }
    });
  });

  const lookups: Array<[string, (input: unknown) => ParseResult<object>, object, string[], string[]]> = [
    ['parseMultisigInstantiationInfo', parseMultisigInstantiationInfo, instantiation, ['sender', 'txId'], ['chain', 'coin', 'network']],
    ['parseMultisigContractInfo', parseMultisigContractInfo, multisigInfo, ['multisigContractAddress'], ['chain', 'coin', 'network']],
    ['parseTokenContractInfo', parseTokenContractInfo, tokenInfo, ['tokenAddress'], ['chain', 'coin', 'network']]
  ];

  for (const [name, parse, valid, required, optional] of lookups) {
    describe(name, function() {
      it('should accept the body a client sends and drop null fields without changing the input', function() {
        dataOf(parse(valid)).should.deep.equal(valid);
        const body = { ...valid, chain: null, network: null };
        const { chain: _chain, network: _network, ...rest } = body;
        dataOf(parse(body)).should.deep.equal(rest);
        chai.expect(body.chain).to.equal(null);
      });

      for (const field of required) {
        it(`should require a non-empty ${field}`, function() {
          messageOf(parse({ ...valid, [field]: undefined })).should.equal(`Required argument: ${field} missing.`);
          messageOf(parse({ ...valid, [field]: null })).should.equal(`Required argument: ${field} missing.`);
          messageOf(parse({ ...valid, [field]: '' })).should.equal(`Invalid ${field}`);
        });
      }

      for (const field of [...required, ...optional]) {
        for (const value of NOT_STRINGS) {
          it(`should reject ${field}=${JSON.stringify(value)}`, function() {
            messageOf(parse({ ...valid, [field]: value })).should.equal(`Invalid ${field}`);
          });
        }
      }
    });
  }

  describe('parseTokenAllowance', function() {
    it('should select only the five lookup fields', function() {
      dataOf(parseTokenAllowance({ ...allowance, extra: true })).should.deep.equal(allowance);
    });

    for (const field of Object.keys(allowance)) {
      it(`should keep the missing-arguments error for a missing or null ${field}`, function() {
        messageOf(parseTokenAllowance({ ...allowance, [field]: undefined })).should.equal(ALLOWANCE_MISSING);
        messageOf(parseTokenAllowance({ ...allowance, [field]: null })).should.equal(ALLOWANCE_MISSING);
      });

      for (const value of ['', ...NOT_STRINGS]) {
        it(`should reject ${field}=${JSON.stringify(value)}`, function() {
          messageOf(parseTokenAllowance({ ...allowance, [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }

    it('should keep the missing-arguments error for an empty or absent body', function() {
      messageOf(parseTokenAllowance({})).should.equal(ALLOWANCE_MISSING);
      messageOf(parseTokenAllowance(undefined)).should.equal(ALLOWANCE_MISSING);
    });
  });

  describe('parseNonceRequest', function() {
    it('should accept an address with or without query parameters', function() {
      dataOf(parseNonceRequest({}, '0xaddress'));
      // bitcore-wallet-client sends coin=undefined when it has no coin.
      const request = { address: '0xaddress', coin: 'undefined', chain: 'eth', network: 'sepolia' };
      dataOf(parseNonceRequest({ ...request, address: 'ignored' }, request.address)).should.deep.equal(request);
    });

    it('should require a non-empty address', function() {
      messageOf(parseNonceRequest({}, undefined)).should.equal('Required argument: address missing.');
      messageOf(parseNonceRequest({}, '')).should.equal('Invalid address');
    });

    for (const field of ['coin', 'chain', 'network']) {
      it(`should reject a repeated or nested ${field}`, function() {
        messageOf(parseNonceRequest({ [field]: ['a', 'b'] }, '0xaddress')).should.equal(`Invalid ${field}`);
        messageOf(parseNonceRequest({ [field]: { a: 'b' } }, '0xaddress')).should.equal(`Invalid ${field}`);
      });
    }
  });
});

describe('Blockchain routes validation', function() {
  type Handler = (req: any, res: any) => unknown;

  const PROMISE_METHODS = [
    'estimatePriorityFee', 'estimateGas', 'getMultisigContractInstantiationInfo', 'getMultisigContractInfo',
    'getTokenContractInfo', 'getTokenAllowance', 'getNonce'
  ];

  function stubServer() {
    const server: any = {
      getFeeLevels: sinon.stub().callsFake((_opts, cb) => cb(null, [{ level: 'normal', feePerKb: 1000, nbBlocks: 2 }]))
    };
    for (const method of PROMISE_METHODS) {
      server[method] = sinon.stub().resolves(1);
    }
    return server;
  }

  /** A response whose `sent` promise settles once the handler has written a body. */
  function stubResponse() {
    let onSent: () => void;
    const sent = new Promise<void>(resolve => { onSent = resolve; });
    const response: any = {
      sent,
      headersSent: false,
      status: sinon.stub().returnsThis(),
      json: sinon.stub().callsFake(() => { onSent(); return response; }),
      end: sinon.stub().returnsThis()
    };
    return response;
  }

  function errorHelper() {
    const error = new ApiErrorHelper().setOpts({ disableLogs: true });
    return error.returnError.bind(error);
  }

  function handlerFor(router: express.Router, method: string, path: string): Handler {
    const layer = (router.stack as any[]).find(l => l.route?.path === path && l.route.methods[method]);
    const stack = layer.route.stack;
    return stack[stack.length - 1].handle;
  }

  function setup() {
    const router = express.Router();
    const server = stubServer();
    const context = {
      estimateFeeLimiter: (_req, _res, next) => next(),
      returnError: errorHelper(),
      getServer: sinon.stub().returns(server),
      getServerWithAuth: sinon.stub().callsFake((...args) => args[args.length - 1](server)),
      logDeprecated: sinon.stub(),
      setPublicCache: sinon.stub()
    };
    registerBlockchainRoutes(router, context);
    return { router, server, response: stubResponse(), context };
  }

  async function call(method: string, path: string, req: any) {
    const { router, server, response, context } = setup();
    handlerFor(router, method, path)({ query: {}, params: {}, body: {}, headers: {}, ...req }, response);
    await response.sent;
    return { server, response, context };
  }

  const requests: Array<[string, string, string, any, string]> = [
    ['get', '/v1/feelevels/', 'getFeeLevels', { query: { network: ['livenet'] } }, 'Invalid network'],
    ['get', '/v2/feelevels/', 'getFeeLevels', { query: { chain: ['eth', 'btc'] } }, 'Invalid chain'],
    ['get', '/v2/feelevels/', 'getFeeLevels', { query: { txType: { a: '2' } } }, 'Invalid txType'],
    ['get', '/v1/priorityFee', 'estimatePriorityFee', { query: { chain: 'eth' } }, MISSING_PRIORITY_FEE_PARAMS],
    ['get', '/v1/priorityFee', 'estimatePriorityFee', { query: { chain: ['eth'], network: 'livenet' } }, 'Invalid chain'],
    ['get', '/v1/priorityFee', 'estimatePriorityFee', { query: { chain: 'eth', network: 'livenet', percentile: '101' } }, INVALID_PERCENTILE],
    ['post', '/v3/estimateGas/', 'estimateGas', { body: { ...gas, chain: { $ne: null } } }, 'Invalid chain'],
    ['post', '/v1/ethmultisig/', 'getMultisigContractInstantiationInfo', { body: { txId: '0xtx' } }, 'Required argument: sender missing.'],
    ['post', '/v1/multisig/', 'getMultisigContractInstantiationInfo', { body: { ...instantiation, txId: ['0xtx'] } }, 'Invalid txId'],
    ['post', '/v1/ethmultisig/info', 'getMultisigContractInfo', { body: {} }, 'Required argument: multisigContractAddress missing.'],
    ['post', '/v1/multisig/info', 'getMultisigContractInfo', { body: { multisigContractAddress: '' } }, 'Invalid multisigContractAddress'],
    ['post', '/v1/token/info', 'getTokenContractInfo', { body: { tokenAddress: { $gt: '' } } }, 'Invalid tokenAddress'],
    ['post', '/v1/token/allowance', 'getTokenAllowance', { body: {} }, ALLOWANCE_MISSING],
    ['post', '/v1/token/allowance', 'getTokenAllowance', { body: { ...allowance, ownerAddress: 1 } }, 'Invalid ownerAddress'],
    ['get', '/v1/nonce/:address', 'getNonce', { params: { address: '' } }, 'Invalid address'],
    ['get', '/v1/nonce/:address', 'getNonce', { params: { address: '0xaddress' }, query: { network: ['livenet'] } }, 'Invalid network']
  ];

  for (const [method, path, serviceMethod, req, message] of requests) {
    it(`should answer ${method.toUpperCase()} ${path} with 400 before ${serviceMethod} for ${JSON.stringify(req)}`, async function() {
      const { server, response } = await call(method, path, req);

      response.status.calledOnceWithExactly(400).should.equal(true);
      response.json.calledOnceWithExactly({ code: 'BADREQUEST', message }).should.equal(true);
      server[serviceMethod].called.should.equal(false);
    });
  }

  it('should report bad input to a public route before creating a server or setting the cache header', async function() {
    for (const [method, path, req] of [
      ['get', '/v1/feelevels/', { query: { network: ['livenet'] } }],
      ['get', '/v2/feelevels/', { query: { network: ['livenet'] } }],
      ['get', '/v1/priorityFee', { query: {} }],
      ['post', '/v1/token/allowance', { body: {} }]
    ] as const) {
      const { response, context } = await call(method, path, req);
      response.status.calledOnceWithExactly(400).should.equal(true);
      context.getServer.called.should.equal(false);
      context.setPublicCache.called.should.equal(false);
    }
  });

  it('should log a deprecated fee level request even when its query is bad', async function() {
    const { context } = await call('get', '/v1/feelevels/', { query: { network: ['livenet'] } });
    context.logDeprecated.calledOnce.should.equal(true);
  });

  it('should pass only a non-empty network to getFeeLevels from /v1/feelevels/ and rename feePerKb', async function() {
    const { server, response, context } = await call('get', '/v1/feelevels/', { query: { network: 'testnet', extra: 'x' } });
    server.getFeeLevels.firstCall.args[0].should.deep.equal({ network: 'testnet' });
    response.json.firstCall.args[0].should.deep.equal([{ level: 'normal', feePerKB: 1000, nbBlocks: 2 }]);
    context.setPublicCache.calledOnceWithExactly(response, 30).should.equal(true);

    const { server: emptyNetworkServer } = await call('get', '/v1/feelevels/', { query: { network: '' } });
    emptyNetworkServer.getFeeLevels.firstCall.args[0].should.deep.equal({});
  });

  for (const [query, opts] of [
    [{ coin: 'btc', network: 'livenet' }, { coin: 'btc', chain: 'btc', network: 'livenet' }],
    [{ coin: 'eth', chain: 'matic', txType: '2' }, { coin: 'eth', chain: 'matic', txType: '2' }],
    [{ chain: '', coin: '', network: '', txType: '', extra: 'x' }, {}]
  ]) {
    it(`should map the /v2/feelevels/ query ${JSON.stringify(query)} to getFeeLevels options`, async function() {
      const { server, response, context } = await call('get', '/v2/feelevels/', { query });
      server.getFeeLevels.firstCall.args[0].should.deep.equal(opts);
      context.setPublicCache.calledOnceWithExactly(response, 60).should.equal(true);
    });
  }

  for (const [percentile, expected] of [[undefined, undefined], ['', undefined], ['25', 25], ['0.5', 0.5]] as const) {
    it(`should pass percentile ${JSON.stringify(percentile)} to estimatePriorityFee as ${expected}`, async function() {
      const { server, response, context } = await call('get', '/v1/priorityFee', { query: { chain: 'eth', network: 'livenet', percentile } });
      server.estimatePriorityFee.calledOnceWithExactly({ chain: 'eth', network: 'livenet', percentile: expected }).should.equal(true);
      context.setPublicCache.calledOnceWithExactly(response, 15).should.equal(true);
    });
  }

  it('should forward only supported gas estimate fields, including nulls', async function() {
    const body = { ...gas, to: null, gasPrice: '20', extra: true };
    const { server } = await call('post', '/v3/estimateGas/', { body });
    server.estimateGas.firstCall.args[0].should.deep.equal({ ...gas, to: null, gasPrice: '20' });
    body.extra.should.equal(true);
  });

  it('should drop null fields from the contract lookups without changing the request', async function() {
    for (const [path, serviceMethod, valid] of [
      ['/v1/ethmultisig/', 'getMultisigContractInstantiationInfo', instantiation],
      ['/v1/multisig/', 'getMultisigContractInstantiationInfo', instantiation],
      ['/v1/ethmultisig/info', 'getMultisigContractInfo', multisigInfo],
      ['/v1/multisig/info', 'getMultisigContractInfo', multisigInfo],
      ['/v1/token/info', 'getTokenContractInfo', tokenInfo],
      ['/v1/token/allowance', 'getTokenAllowance', allowance]
    ] as const) {
      const body = { ...valid, extraNull: null, extra: true };
      const { server } = await call('post', path, { body });
      server[serviceMethod].firstCall.args[0].should.deep.equal(valid, path);
      chai.expect(body.extraNull).to.equal(null);
    }
  });

  for (const [query, opts] of [
    [{}, { coin: 'eth', chain: undefined, network: 'livenet' }],
    [{ coin: '', network: '' }, { coin: 'eth', chain: undefined, network: 'livenet' }],
    [{ coin: 'undefined', chain: 'xrp', network: 'testnet', extra: 'x' }, { coin: 'undefined', chain: 'xrp', network: 'testnet' }]
  ]) {
    it(`should default the nonce options for the query ${JSON.stringify(query)}`, async function() {
      const { server } = await call('get', '/v1/nonce/:address', { params: { address: '0xaddress' }, query });
      server.getNonce.calledOnceWithExactly({ ...opts, address: '0xaddress' }).should.equal(true);
    });
  }

  describe('authorization before validation', function() {
    // These use the real getServerWithAuth, so the auth checks run exactly as they do in the app.
    const protectedRequests: Array<[string, string, string, any]> = [
      ['post', '/v3/estimateGas/', 'estimateGas', { body: { chain: 1 } }],
      ['post', '/v1/ethmultisig/', 'getMultisigContractInstantiationInfo', { body: {} }],
      ['post', '/v1/ethmultisig/info', 'getMultisigContractInfo', { body: {} }],
      ['post', '/v1/multisig/', 'getMultisigContractInstantiationInfo', { body: {} }],
      ['post', '/v1/multisig/info', 'getMultisigContractInfo', { body: {} }],
      ['post', '/v1/token/info', 'getTokenContractInfo', { body: {} }],
      ['get', '/v1/nonce/:address', 'getNonce', { params: { address: '' } }]
    ];

    afterEach(function() {
      sinon.restore();
    });

    for (const [method, path, serviceMethod, req] of protectedRequests) {
      it(`should require credentials on ${method.toUpperCase()} ${path} before reading malformed input`, async function() {
        const server = stubServer();
        const getInstanceWithAuth = sinon.stub(WalletService, 'getInstanceWithAuth').callsFake((_auth, cb) => cb(null!, server));
        const router = express.Router();
        const returnError = errorHelper();
        const helpers = createRouteHelpers(returnError);
        registerBlockchainRoutes(router, {
          estimateFeeLimiter: (_req, _res, next) => next(),
          returnError,
          getServer: sinon.stub(),
          getServerWithAuth: helpers.getServerWithAuth,
          logDeprecated: sinon.stub(),
          setPublicCache: sinon.stub()
        });
        const response = stubResponse();
        const headers = {};
        handlerFor(router, method, path)({
          method: method.toUpperCase(),
          url: path,
          query: {},
          params: {},
          body: {},
          ...req,
          headers,
          header: (name: string) => headers[name.toLowerCase()]
        }, response);
        await response.sent;

        getInstanceWithAuth.called.should.equal(false);
        response.status.calledOnceWithExactly(401).should.equal(true);
        response.json.calledOnceWithExactly({ code: 'NOT_AUTHORIZED', message: Errors.NOT_AUTHORIZED.message }).should.equal(true);
        server[serviceMethod].called.should.equal(false);
      });
    }
  });
});
