'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import express from 'express';
import sinon from 'sinon';
import { ClientError } from '../../src/lib/errors/clienterror';
import { Errors } from '../../src/lib/errors/errordefinitions';
import { createRouteHelpers } from '../../src/lib/routes/context';
import { ApiErrorHelper } from '../../src/lib/routes/helpers/error';
import { registerWalletDataRoutes } from '../../src/lib/routes/walletdata';
import { WalletService } from '../../src/lib/server';
import type { ParseResult } from '../../src/lib/validators/helpers';
import {
  parseAddressesQuery,
  parseBalanceAtTimeRequest,
  parseBalanceQuery,
  parseBroadcastRawTx,
  parseCreateAddress,
  parseLegacyCreateAddress,
  parseSendMaxInfoQuery,
  parseTxCoinsQuery,
  parseUtxosQuery
} from '../../src/lib/validators/walletdata';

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

const COIN_UNSUPPORTED = 'coin is not longer supported in getBalance';
const ONE_ADDRESS_ONLY = 'Addresses option only support 1 address';
const NOT_STRINGS = [1, true, ['x'], { $ne: null }];
const NOT_QUERY_STRINGS = [['a', 'b'], { a: 'b' }];

describe('Wallet data route validators', function() {
  describe('parseCreateAddress', function() {
    it('should accept an empty body and boolean options', function() {
      dataOf(parseCreateAddress({})).should.deep.equal({});
      const body = { ignoreMaxGap: true, isChange: false, noCashAddr: true, singleAddress: false, doNotMigrate: true };
      dataOf(parseCreateAddress({ ...body, extra: true })).should.deep.equal(body);
    });

    it('should drop null fields without changing the input', function() {
      const body = { isChange: null, ignoreMaxGap: true };
      dataOf(parseCreateAddress(body)).should.deep.equal({ ignoreMaxGap: true });
      chai.expect(body.isChange).to.equal(null);
    });

    for (const field of ['ignoreMaxGap', 'isChange', 'noCashAddr', 'singleAddress', 'doNotMigrate']) {
      for (const value of ['true', 1, [true], { $ne: false }]) {
        it(`should reject ${field}=${JSON.stringify(value)}`, function() {
          messageOf(parseCreateAddress({ [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }

    it('should reject a body that is not an object', function() {
      for (const body of [undefined, 'address', 1, []]) {
        should.exist(messageOf(parseCreateAddress(body)));
      }
    });
  });

  describe('parseLegacyCreateAddress', function() {
    it('should accept an empty body and force noCashAddr whatever the client sent', function() {
      dataOf(parseLegacyCreateAddress({})).should.deep.equal({ noCashAddr: true });
      for (const noCashAddr of [false, null, 'x', { $ne: true }]) {
        dataOf(parseLegacyCreateAddress({ isChange: true, noCashAddr })).should.deep.equal({ isChange: true, noCashAddr: true });
      }
    });

    it('should drop null fields without changing the input', function() {
      const body = { isChange: null, ignoreMaxGap: true };
      dataOf(parseLegacyCreateAddress(body)).should.deep.equal({ ignoreMaxGap: true, noCashAddr: true });
      body.should.deep.equal({ isChange: null, ignoreMaxGap: true });
    });

    it('should validate the other options as v4 does', function() {
      messageOf(parseLegacyCreateAddress({ isChange: 'true' })).should.equal('Invalid isChange');
    });

    it('should reject a body that is not an object, as v4 does', function() {
      for (const body of [undefined, 'address', 1, [], [{ isChange: true }], ['x']]) {
        messageOf(parseLegacyCreateAddress(body)).should.equal(messageOf(parseCreateAddress(body)));
      }
    });
  });

  describe('parseAddressesQuery', function() {
    it('should accept paging, filters and repeated addresses', function() {
      const query = { limit: '4', skip: '0', reverse: '1', noChange: 'true', addresses: ['a', 'b,c'] };
      dataOf(parseAddressesQuery(query)).should.deep.equal({
        limit: 4, skip: 0, reverse: true, noChange: true, addresses: ['a', 'b,c']
      });
      dataOf(parseAddressesQuery({ addresses: 'a,b' })).should.deep.equal({ reverse: false, noChange: false, addresses: ['a', 'b'] });
    });

    for (const field of ['limit', 'skip']) {
      for (const value of ['', '-1', '1.5', 'abc', '0x10', ['1', '2']]) {
        it(`should reject ${field}=${JSON.stringify(value)}`, function() {
          messageOf(parseAddressesQuery({ [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }

    it('should reject nested parameters', function() {
      for (const field of ['reverse', 'noChange', 'addresses']) {
        messageOf(parseAddressesQuery({ [field]: { a: '1' } })).should.match(new RegExp(`^Invalid ${field}`));
      }
      messageOf(parseAddressesQuery({ reverse: ['1', '1'] })).should.equal('Invalid reverse');
    });
  });

  describe('parseBalanceQuery', function() {
    it('should accept the balance options and an empty coin', function() {
      const query = { twoStep: '1', tokenAddress: '0xToken', multisigContractAddress: '0xMultisig' };
      dataOf(parseBalanceQuery({ ...query, wallet: 'ignored' })).should.deep.equal({ ...query, twoStep: true });
      dataOf(parseBalanceQuery({ coin: '' }));
    });

    it('should reject a coin with the error the service returned before', function() {
      messageOf(parseBalanceQuery({ coin: 'btc' })).should.equal(COIN_UNSUPPORTED);
    });

    for (const field of ['coin', 'twoStep', 'tokenAddress', 'multisigContractAddress']) {
      for (const value of NOT_QUERY_STRINGS) {
        it(`should reject ${field}=${JSON.stringify(value)}`, function() {
          messageOf(parseBalanceQuery({ [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }
  });

  describe('parseBalanceAtTimeRequest', function() {
    it('should accept a time with or without a token address', function() {
      dataOf(parseBalanceAtTimeRequest({}, '2025-01-15'));
      dataOf(parseBalanceAtTimeRequest({ tokenAddress: '0xToken' }, '2025-01-15'));
    });

    it('should require a non-empty time', function() {
      messageOf(parseBalanceAtTimeRequest({}, undefined)).should.equal('Required argument: time missing.');
      messageOf(parseBalanceAtTimeRequest({}, '')).should.equal('Invalid time');
    });

    for (const value of NOT_QUERY_STRINGS) {
      it(`should reject tokenAddress=${JSON.stringify(value)}`, function() {
        messageOf(parseBalanceAtTimeRequest({ tokenAddress: value }, 't')).should.equal('Invalid tokenAddress');
      });
    }
  });

  describe('parseSendMaxInfoQuery', function() {
    it('should accept fee options and flags', function() {
      const query = { feePerKb: '10000', feeLevel: 'priority', txType: '2', excludeUnconfirmedUtxos: '1', returnInputs: '1' };
      dataOf(parseSendMaxInfoQuery(query)).should.deep.equal({
        feePerKb: 10000, feeLevel: NaN, txType: 2, excludeUnconfirmedUtxos: true, returnInputs: true
      });
      dataOf(parseSendMaxInfoQuery({ feePerKb: '1100.0000000000002' }));
    });

    for (const value of ['', '-1', 'abc', '1e4', '0x10', ' 100', ['1', '2']]) {
      it(`should reject feePerKb=${JSON.stringify(value)}`, function() {
        messageOf(parseSendMaxInfoQuery({ feePerKb: value })).should.equal('Invalid feePerKb');
      });
    }

    for (const value of ['', '-1', '1.5', 'eip1559']) {
      it(`should reject txType=${JSON.stringify(value)}`, function() {
        messageOf(parseSendMaxInfoQuery({ txType: value })).should.equal('Invalid txType');
      });
    }

    for (const field of ['feeLevel', 'excludeUnconfirmedUtxos', 'returnInputs']) {
      for (const value of NOT_QUERY_STRINGS) {
        it(`should reject ${field}=${JSON.stringify(value)}`, function() {
          messageOf(parseSendMaxInfoQuery({ [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }
  });

  describe('parseUtxosQuery', function() {
    it('should accept no address, an empty address or one address', function() {
      dataOf(parseUtxosQuery({})).should.deep.equal({});
      dataOf(parseUtxosQuery({ addresses: '' }));
      dataOf(parseUtxosQuery({ addresses: 'address' }));
    });

    it('should reject more than one address with the error the service returned before', function() {
      for (const addresses of ['a,b', 'a,']) {
        messageOf(parseUtxosQuery({ addresses })).should.equal(ONE_ADDRESS_ONLY);
      }
    });

    for (const value of NOT_QUERY_STRINGS) {
      it(`should reject addresses=${JSON.stringify(value)}`, function() {
        messageOf(parseUtxosQuery({ addresses: value })).should.equal('Invalid addresses');
      });
    }
  });

  describe('parseTxCoinsQuery', function() {
    it('should accept a txId and ignore the other parameters clients send', function() {
      dataOf(parseTxCoinsQuery({ txId: 'txid', coin: 'btc', network: 'livenet' })).txId.should.equal('txid');
    });

    it('should require a non-empty txId', function() {
      messageOf(parseTxCoinsQuery({})).should.equal('Required argument: txId missing.');
      messageOf(parseTxCoinsQuery({ txId: '' })).should.equal('Invalid txId');
    });

    for (const value of NOT_QUERY_STRINGS) {
      it(`should reject txId=${JSON.stringify(value)}`, function() {
        messageOf(parseTxCoinsQuery({ txId: value })).should.equal('Invalid txId');
      });
    }
  });

  describe('parseBroadcastRawTx', function() {
    const valid = { network: 'testnet', rawTx: 'raw' };

    it('should accept a raw tx with a chain, a coin, or neither', function() {
      dataOf(parseBroadcastRawTx({ ...valid, extra: true })).should.deep.equal(valid);
      dataOf(parseBroadcastRawTx({ ...valid, chain: 'btc' }));
      dataOf(parseBroadcastRawTx({ ...valid, coin: 'bch' }));
    });

    it('should accept a batch of raw txs as given', function() {
      for (const rawTx of [['raw'], ['raw1', 'raw2']]) {
        const body = { ...valid, rawTx };
        dataOf(parseBroadcastRawTx(body)).rawTx.should.deep.equal(rawTx);
        body.rawTx.should.deep.equal(rawTx);
      }
    });

    for (const rawTx of [[], ['raw', 1], ['raw', null], [['raw']], ['raw', ''], ['']]) {
      it(`should reject rawTx=${JSON.stringify(rawTx)}`, function() {
        messageOf(parseBroadcastRawTx({ ...valid, rawTx })).should.match(/^Invalid rawTx/);
      });
    }

    it('should accept a batch with a chain, a coin, or a null network', function() {
      const rawTx = ['raw1', 'raw2'];
      dataOf(parseBroadcastRawTx({ ...valid, rawTx, chain: 'eth' }));
      dataOf(parseBroadcastRawTx({ ...valid, rawTx, coin: 'eth' }));
      dataOf(parseBroadcastRawTx({ rawTx, network: null })).should.have.property('network', null);
    });

    it('should keep a present null or empty network, which the service treats as livenet', function() {
      dataOf(parseBroadcastRawTx({ ...valid, network: null })).should.have.property('network', null);
      dataOf(parseBroadcastRawTx({ ...valid, network: '' })).network!.should.equal('');
      dataOf(parseBroadcastRawTx({ ...valid, chain: null, coin: null }));
    });

    for (const field of ['network', 'rawTx']) {
      it(`should require ${field}`, function() {
        const { [field]: _omitted, ...rest } = valid as any;
        messageOf(parseBroadcastRawTx(rest)).should.equal(`Required argument: ${field} missing.`);
      });
    }

    it('should reject an empty or null rawTx', function() {
      messageOf(parseBroadcastRawTx({ ...valid, rawTx: '' })).should.equal('Invalid rawTx');
      messageOf(parseBroadcastRawTx({ ...valid, rawTx: null })).should.equal('Invalid rawTx');
    });

    for (const field of ['network', 'rawTx', 'chain', 'coin']) {
      // A rawTx array is a batch, covered above.
      for (const value of NOT_STRINGS.filter(v => field !== 'rawTx' || !Array.isArray(v))) {
        it(`should reject ${field}=${JSON.stringify(value)}`, function() {
          messageOf(parseBroadcastRawTx({ ...valid, [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }
  });
});

describe('Wallet data routes validation', function() {
  type Handler = (req: any, res: any) => unknown;

  const SERVICE_METHODS = [
    'createAddress', 'getAddresses', 'getBalance', 'getBalanceAtTime', 'getSendMaxInfo', 'getUtxos',
    'getCoinsForTx', 'broadcastRawTx'
  ];

  function stubServer() {
    const server: any = {};
    for (const method of SERVICE_METHODS) {
      server[method] = sinon.stub().callsArgWith(1, null, {});
    }
    return server;
  }

  function stubResponse() {
    return {
      status: sinon.stub().returnsThis(),
      json: sinon.stub().returnsThis(),
      end: sinon.stub().returnsThis()
    } as any;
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

  async function call(method: string, path: string, req: any) {
    const router = express.Router();
    const server = stubServer();
    registerWalletDataRoutes(router, {
      returnError: errorHelper(),
      logDeprecated: sinon.stub(),
      getServerWithAuth: sinon.stub().callsFake((...args) => args[args.length - 1](server))
    });
    const response = stubResponse();
    await handlerFor(router, method, path)({ query: {}, params: {}, body: {}, headers: {}, ...req }, response);
    return { server, response };
  }

  const requests: Array<[string, string, string, any, string]> = [
    ['post', '/v3/addresses/', 'createAddress', { body: { isChange: 'true' } }, 'Invalid isChange'],
    ['post', '/v4/addresses/', 'createAddress', { body: { ignoreMaxGap: 1 } }, 'Invalid ignoreMaxGap'],
    ['post', '/v3/addresses/', 'createAddress', { body: [] }, 'Invalid request'],
    ['post', '/v4/addresses/', 'createAddress', { body: [] }, 'Invalid request'],
    ['post', '/v3/addresses/', 'createAddress', { body: [{ isChange: true }] }, 'Invalid request'],
    ['post', '/v4/addresses/', 'createAddress', { body: [{ isChange: true }] }, 'Invalid request'],
    ['get', '/v1/addresses/', 'getAddresses', { query: { limit: 'abc' } }, 'Invalid limit'],
    ['get', '/v2/addresses/', 'getAddresses', { query: { limit: 'abc' } }, 'Invalid limit'],
    ['get', '/v2/addresses/', 'getAddresses', { query: { addresses: { a: 'b' } } }, 'Invalid addresses'],
    ['get', '/v1/balance/', 'getBalance', { query: { coin: 'btc' } }, COIN_UNSUPPORTED],
    ['get', '/v1/balance/', 'getBalance', { query: { tokenAddress: ['a', 'b'] } }, 'Invalid tokenAddress'],
    ['get', '/v1/balance/:time/', 'getBalanceAtTime', { params: { time: 't' }, query: { tokenAddress: { a: 'b' } } }, 'Invalid tokenAddress'],
    ['get', '/v1/sendmaxinfo/', 'getSendMaxInfo', { query: { feePerKb: 'abc' } }, 'Invalid feePerKb'],
    ['get', '/v1/sendmaxinfo/', 'getSendMaxInfo', { query: { feeLevel: ['normal', 'priority'] } }, 'Invalid feeLevel'],
    ['get', '/v1/utxos/', 'getUtxos', { query: { addresses: 'a,b' } }, ONE_ADDRESS_ONLY],
    ['get', '/v1/utxos/', 'getUtxos', { query: { addresses: ['a', 'b'] } }, 'Invalid addresses'],
    ['get', '/v1/txcoins/', 'getCoinsForTx', { query: {} }, 'Required argument: txId missing.'],
    ['get', '/v1/txcoins/', 'getCoinsForTx', { query: { txId: { $ne: '' } } }, 'Invalid txId'],
    ['post', '/v1/broadcast_raw/', 'broadcastRawTx', { body: undefined }, 'Required argument: rawTx missing.'],
    ['post', '/v1/broadcast_raw/', 'broadcastRawTx', { body: { rawTx: 'raw' } }, 'Required argument: network missing.'],
    ['post', '/v1/broadcast_raw/', 'broadcastRawTx', { body: { network: 'livenet', rawTx: { a: 'raw' } } }, 'Invalid rawTx'],
    ['post', '/v1/broadcast_raw/', 'broadcastRawTx', { body: { network: 'livenet', rawTx: [] } }, 'Invalid rawTx']
  ];

  for (const [method, path, serviceMethod, req, message] of requests) {
    it(`should answer ${method.toUpperCase()} ${path} with 400 before ${serviceMethod} for ${JSON.stringify(req)}`, async function() {
      const { server, response } = await call(method, path, req);

      response.status.calledOnceWithExactly(400).should.equal(true);
      response.json.calledOnceWithExactly({ code: 'BADREQUEST', message }).should.equal(true);
      server[serviceMethod].called.should.equal(false);
    });
  }

  it('should create a legacy-format address on v3 without changing the request', async function() {
    const body = { isChange: true, noCashAddr: false };
    const { server } = await call('post', '/v3/addresses/', { body });

    server.createAddress.firstCall.args[0].should.deep.equal({ isChange: true, noCashAddr: true });
    body.should.deep.equal({ isChange: true, noCashAddr: false });
  });

  it('should force noCashAddr on v3 whatever its value, without changing the request', async function() {
    for (const noCashAddr of [null, 'x']) {
      const body = { noCashAddr };
      const { server } = await call('post', '/v3/addresses/', { body });

      server.createAddress.firstCall.args[0].should.deep.equal({ noCashAddr: true });
      body.should.deep.equal({ noCashAddr });
    }
  });

  it('should create an address on v3 from an empty body', async function() {
    const { server } = await call('post', '/v3/addresses/', { body: {} });

    server.createAddress.firstCall.args[0].should.deep.equal({ noCashAddr: true });
  });

  it('should pass a copy of the v4 body without its nulls', async function() {
    const body = { ignoreMaxGap: true, isChange: null };
    const { server } = await call('post', '/v4/addresses/', { body });

    const opts = server.createAddress.firstCall.args[0];
    opts.should.deep.equal({ ignoreMaxGap: true });
    opts.should.not.equal(body);
  });

  it('should preserve the v1 noChange default and overrides without rewriting the request', async function() {
    const query = Object.freeze({ extra: 'ignored', addresses: ['a', 'b'] });
    const { server } = await call('get', '/v1/addresses/', { query });
    server.getAddresses.firstCall.args[0].should.deep.equal({ noChange: true, reverse: false, addresses: ['a', 'b'] });
    const override = await call('get', '/v1/addresses/', { query: { noChange: '0' } });
    override.server.getAddresses.firstCall.args[0].should.deep.equal({ noChange: false, reverse: false });
  });

  it('should convert address query parameters to service options', async function() {
    const { server } = await call('get', '/v2/addresses/', {
      query: { limit: '4', skip: '2', reverse: '1', noChange: 'true', addresses: 'a,b' }
    });

    server.getAddresses.firstCall.args[0].should.deep.equal({
      limit: 4, skip: 2, reverse: true, noChange: true, addresses: ['a', 'b']
    });
  });

  it('should pass repeated addresses through as given', async function() {
    const { server } = await call('get', '/v2/addresses/', { query: { addresses: ['a', 'b'] } });

    server.getAddresses.firstCall.args[0].should.deep.equal({ reverse: false, noChange: false, addresses: ['a', 'b'] });
  });

  it('should convert balance query parameters to service options', async function() {
    const { server } = await call('get', '/v1/balance/', {
      query: { twoStep: '1', tokenAddress: '0xToken', multisigContractAddress: '0xMultisig', coin: '' }
    });

    server.getBalance.firstCall.args[0].should.deep.equal({
      twoStep: true, tokenAddress: '0xToken', multisigContractAddress: '0xMultisig'
    });
  });

  it('should pass the time and a token address to getBalanceAtTime', async function() {
    let { server } = await call('get', '/v1/balance/:time/', { params: { time: 't' }, query: { tokenAddress: '0xToken' } });
    server.getBalanceAtTime.firstCall.args[0].should.deep.equal({ time: 't', tokenAddress: '0xToken' });

    ({ server } = await call('get', '/v1/balance/:time/', { params: { time: 't' }, query: { tokenAddress: '' } }));
    server.getBalanceAtTime.firstCall.args[0].should.deep.equal({ time: 't' });
  });

  it('should convert send-max query parameters to service options', async function() {
    const { server } = await call('get', '/v1/sendmaxinfo/', {
      query: { txType: '0', excludeUnconfirmedUtxos: '1', returnInputs: '0' }
    });

    server.getSendMaxInfo.firstCall.args[0].should.deep.equal({ txType: 0, excludeUnconfirmedUtxos: true });
  });

  describe('sendmaxinfo fee options, as the route has always passed them', function() {
    // The service ignores a NaN feeLevel and fails any other number: see '#getSendMaxInfo' in the
    // integration tests for the fees those options produce.
    for (const feeLevel of ['priority', 'normal', 'economy', 'superEconomy']) {
      it(`should pass the fee level name ${feeLevel} as NaN`, async function() {
        const { server } = await call('get', '/v1/sendmaxinfo/', { query: { feeLevel } });

        const opts = server.getSendMaxInfo.firstCall.args[0];
        Object.keys(opts).should.deep.equal(['feeLevel']);
        Number.isNaN(opts.feeLevel).should.equal(true);
      });
    }

    it('should pass an explicit fee per kB as a number', async function() {
      const { server } = await call('get', '/v1/sendmaxinfo/', { query: { feePerKb: '10000' } });

      server.getSendMaxInfo.firstCall.args[0].should.deep.equal({ feePerKb: 10000 });
    });

    it('should pass a fee level name with a fee per kB as NaN beside the fee per kB', async function() {
      const { server } = await call('get', '/v1/sendmaxinfo/', { query: { feeLevel: 'priority', feePerKb: '10000' } });

      const opts = server.getSendMaxInfo.firstCall.args[0];
      opts.feePerKb.should.equal(10000);
      Number.isNaN(opts.feeLevel).should.equal(true);
    });

    for (const [feeLevel, expected] of [['5', 5], ['2.5', 2.5], ['0', 0]] as const) {
      it(`should pass the numeric fee level ${feeLevel} as ${expected}`, async function() {
        const { server } = await call('get', '/v1/sendmaxinfo/', { query: { feeLevel } });

        server.getSendMaxInfo.firstCall.args[0].should.deep.equal({ feeLevel: expected });
      });
    }

    it('should leave out an empty fee level', async function() {
      const { server } = await call('get', '/v1/sendmaxinfo/', { query: { feeLevel: '' } });

      server.getSendMaxInfo.firstCall.args[0].should.deep.equal({});
    });
  });

  it('should look up the UTXOs of one address, or of the wallet when none is given', async function() {
    let { server } = await call('get', '/v1/utxos/', { query: { addresses: 'address' } });
    server.getUtxos.firstCall.args[0].should.deep.equal({ addresses: ['address'] });

    ({ server } = await call('get', '/v1/utxos/', { query: { addresses: '' } }));
    server.getUtxos.firstCall.args[0].should.deep.equal({});
  });

  it('should pass only the txId to getCoinsForTx', async function() {
    const { server } = await call('get', '/v1/txcoins/', { query: { txId: 'txid', coin: 'btc', network: 'livenet' } });

    server.getCoinsForTx.firstCall.args[0].should.deep.equal({ txId: 'txid' });
  });

  it('should broadcast a batch of raw txs unchanged', async function() {
    const rawTx = ['raw1', 'raw2'];
    const { server, response } = await call('post', '/v1/broadcast_raw/', { body: { network: 'livenet', rawTx } });

    response.status.called.should.equal(false);
    server.broadcastRawTx.firstCall.args[0].should.deep.equal({ network: 'livenet', rawTx });
    server.broadcastRawTx.firstCall.args[0].rawTx.should.deep.equal(rawTx);
  });

  it('should broadcast a copy of the body, keeping a null network', async function() {
    const body = { network: null, rawTx: 'raw', chain: 'btc' };
    const { server } = await call('post', '/v1/broadcast_raw/', { body });

    const opts = server.broadcastRawTx.firstCall.args[0];
    opts.should.deep.equal(body);
    opts.should.not.equal(body);
  });

  describe('authorization before validation', function() {
    // These use the real getServerWithAuth, so the auth checks run exactly as they do in the app.
    const protectedRequests: Array<[string, string, string, any]> = [
      ['post', '/v3/addresses/', 'createAddress', { body: [] }],
      ['post', '/v4/addresses/', 'createAddress', { body: { isChange: 'true' } }],
      ['post', '/v4/addresses/', 'createAddress', { body: [] }],
      ['get', '/v1/addresses/', 'getAddresses', { query: { limit: 'abc' } }],
      ['get', '/v2/addresses/', 'getAddresses', { query: { limit: 'abc' } }],
      ['get', '/v1/balance/', 'getBalance', { query: { coin: 'btc' } }],
      ['get', '/v1/sendmaxinfo/', 'getSendMaxInfo', { query: { feePerKb: 'abc' } }],
      ['get', '/v1/utxos/', 'getUtxos', { query: { addresses: 'a,b' } }],
      ['get', '/v1/txcoins/', 'getCoinsForTx', { query: {} }],
      ['post', '/v1/broadcast_raw/', 'broadcastRawTx', { body: {} }]
    ];

    afterEach(function() {
      sinon.restore();
    });

    it('should authenticate the original v1 address URL before applying defaults and filtering the query', async function() {
      const server = stubServer();
      const auth = sinon.stub(WalletService, 'getInstanceWithAuth').callsFake((_auth, cb) => cb(null!, server));
      const router = express.Router();
      const returnError = errorHelper();
      registerWalletDataRoutes(router, { ...createRouteHelpers(returnError), returnError });
      const url = '/v1/addresses/?limit=2&extra=ignored';
      const headers = { 'x-identity': 'id', 'x-signature': 'sig' };
      await handlerFor(router, 'get', '/v1/addresses/')({
        method: 'GET', url, body: {}, query: { limit: '2', extra: 'ignored' },
        header: (name: string) => headers[name]
      }, stubResponse());

      auth.firstCall.args[0].message.should.equal(`get|${url}|{}`);
      server.getAddresses.firstCall.args[0].should.deep.equal({ limit: 2, reverse: false, noChange: true });
    });

    for (const [method, path, serviceMethod, req] of protectedRequests) {
      it(`should require credentials on ${method.toUpperCase()} ${path} before reading malformed input`, async function() {
        const server = stubServer();
        const getInstanceWithAuth = sinon.stub(WalletService, 'getInstanceWithAuth').callsFake((_auth, cb) => cb(null!, server));
        const router = express.Router();
        const returnError = errorHelper();
        const helpers = createRouteHelpers(returnError);
        registerWalletDataRoutes(router, {
          returnError,
          logDeprecated: sinon.stub(),
          getServerWithAuth: helpers.getServerWithAuth
        });
        const response = stubResponse();
        const headers = {};
        await handlerFor(router, method, path)({
          method: method.toUpperCase(),
          url: path,
          query: {},
          params: {},
          body: {},
          ...req,
          headers,
          header: (name: string) => headers[name.toLowerCase()]
        }, response);

        getInstanceWithAuth.called.should.equal(false);
        response.status.calledOnceWithExactly(401).should.equal(true);
        response.json.calledOnceWithExactly({ code: 'NOT_AUTHORIZED', message: Errors.NOT_AUTHORIZED.message }).should.equal(true);
        server[serviceMethod].called.should.equal(false);
      });
    }
  });
});
