'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import express from 'express';
import sinon from 'sinon';
import supertest from 'supertest';
import { ClientError } from '../../src/lib/errors/clienterror';
import { Errors } from '../../src/lib/errors/errordefinitions';
import { createRouteHelpers } from '../../src/lib/routes/context';
import { ApiErrorHelper } from '../../src/lib/routes/helpers/error';
import { registerMaintenanceRoutes } from '../../src/lib/routes/maintenance';
import { WalletService } from '../../src/lib/server';
import { Stats } from '../../src/lib/stats';
import type { ParseResult } from '../../src/lib/validators/helpers';
import {
  MAX_SCAN_START_INDEX,
  parseClearCacheQuery,
  parseEditTxNote,
  parseStartScan,
  parseStatsQuery,
  parseTxNoteRef,
  parseTxNotesQuery
} from '../../src/lib/validators/maintenance';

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

const txid = 'a'.repeat(64);
const MAX_START = 2 ** 31 - 3000;
const OVERFLOW_DIGITS = '9'.repeat(400);

describe('Maintenance route validators', function() {
  describe('parseStartScan', function() {
    it('should accept an empty body, the copayer branch flag, and a start index', function() {
      dataOf(parseStartScan({})).should.deep.equal({});
      dataOf(parseStartScan({ includeCopayerBranches: true })).should.deep.equal({ includeCopayerBranches: true });
      dataOf(parseStartScan({ includeCopayerBranches: false, startIdx: 0 }, true))
        .should.deep.equal({ includeCopayerBranches: false, startIdx: 0 });
      dataOf(parseStartScan({ startIdx: 25 }, true)).should.deep.equal({ startIdx: 25 });
    });

    it('should omit internal options and restrict startIdx to support staff', function() {
      const body = { startingStep: 1, startIdx: '25', includeCopayerBranches: false };
      dataOf(parseStartScan(body)).should.deep.equal({ includeCopayerBranches: false });
      dataOf(parseStartScan(body, true)).should.deep.equal({ includeCopayerBranches: false, startIdx: 25 });
    });

    it('should convert a start index written as digits', function() {
      dataOf(parseStartScan({ startIdx: '25' }, true)).should.deep.equal({ startIdx: 25 });
    });

    it('should drop null fields without changing the input', function() {
      const input = { includeCopayerBranches: null, startIdx: null };
      dataOf(parseStartScan(input)).should.deep.equal({});
      chai.expect(input.startIdx).to.equal(null);
    });

    for (const includeCopayerBranches of ['true', 1, [true], { $ne: null }]) {
      it(`should reject includeCopayerBranches=${JSON.stringify(includeCopayerBranches)}`, function() {
        messageOf(parseStartScan({ includeCopayerBranches })).should.equal('Invalid includeCopayerBranches');
      });
    }

    it('should leave room below the last non-hardened index for the power scan\'s 3 inactive addresses', function() {
      MAX_SCAN_START_INDEX.should.equal(MAX_START);
      (MAX_START + 2999).should.equal(2 ** 31 - 1);
    });

    it('should accept the highest start index in either form', function() {
      dataOf(parseStartScan({ startIdx: MAX_START }, true)).should.deep.equal({ startIdx: MAX_START });
      dataOf(parseStartScan({ startIdx: String(MAX_START) }, true)).should.deep.equal({ startIdx: MAX_START });
      dataOf(parseStartScan({ startIdx: '0' }, true)).should.deep.equal({ startIdx: 0 });
    });

    for (const startIdx of [
      MAX_START + 1, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1, 2 ** 32, Number.MAX_SAFE_INTEGER, Infinity,
      String(MAX_START + 1), String(2 ** 31 - 1), String(2 ** 31), String(2 ** 32), OVERFLOW_DIGITS
    ]) {
      it(`should reject the out-of-range startIdx ${JSON.stringify(startIdx).slice(0, 24)}`, function() {
        messageOf(parseStartScan({ startIdx })).should.equal('Invalid startIdx');
      });
    }

    for (const startIdx of [-1, 1.5, NaN, '', 'abc', '-1', '1.5', ' 1', true, [1], { $gt: 0 }]) {
      it(`should reject startIdx=${JSON.stringify(startIdx)}`, function() {
        messageOf(parseStartScan({ startIdx })).should.equal('Invalid startIdx');
      });
    }

    it('should treat a missing body as a default scan', function() {
      dataOf(parseStartScan(undefined)).should.deep.equal({});
      dataOf(parseStartScan(null)).should.deep.equal({});
    });

    it('should reject a body that is not an object', function() {
      for (const input of ['scan', [{}]]) {
        should.exist(messageOf(parseStartScan(input)));
      }
    });
  });

  describe('parseStatsQuery', function() {
    it('should accept each filter, empty filters, and none', function() {
      dataOf(parseStatsQuery({}));
      dataOf(parseStatsQuery({ coin: '', network: '', extra: true })).should.deep.equal({});
      const query = { coin: 'eth', network: 'testnet', from: '2026-01-01', to: '2026-02-01' };
      dataOf(parseStatsQuery(query)).should.deep.equal(query);
    });

    for (const field of ['network', 'coin', 'from', 'to']) {
      it(`should reject a repeated or nested ${field}`, function() {
        messageOf(parseStatsQuery({ [field]: ['a', 'b'] })).should.equal(`Invalid ${field}`);
        messageOf(parseStatsQuery({ [field]: { $regex: '.*' } })).should.equal(`Invalid ${field}`);
      });
    }
  });

  describe('parseTxNoteRef', function() {
    it('should accept any non-empty txid', function() {
      dataOf(parseTxNoteRef({ txid })).should.deep.equal({ txid });
      dataOf(parseTxNoteRef({ txid: 'abc' })).should.deep.equal({ txid: 'abc' });
    });

    it('should reject a missing, empty or non-string txid', function() {
      messageOf(parseTxNoteRef({})).should.equal('Required argument: txid missing.');
      messageOf(parseTxNoteRef({ txid: '' })).should.equal('Invalid txid');
      messageOf(parseTxNoteRef({ txid: [txid] })).should.equal('Invalid txid');
      messageOf(parseTxNoteRef({ txid: { $ne: null } })).should.equal('Invalid txid');
    });
  });

  describe('parseEditTxNote', function() {
    it('should accept a body, an empty or null body, and none', function() {
      dataOf(parseEditTxNote({ body: 'note' }, txid)).should.deep.equal({ txid, body: 'note' });
      dataOf(parseEditTxNote({ body: '' }, txid)).should.deep.equal({ txid, body: '' });
      dataOf(parseEditTxNote({ body: null }, txid)).should.deep.equal({ txid, body: null });
      dataOf(parseEditTxNote({}, txid)).should.deep.equal({ txid });
    });

    it('should use the given txid over one in the body, without changing the body', function() {
      const body = { txid: 'other', body: 'note', extra: true };
      dataOf(parseEditTxNote(body, txid)).should.deep.equal({ txid, body: 'note' });
      body.should.deep.equal({ txid: 'other', body: 'note', extra: true });
    });

    it('should require a non-empty txid', function() {
      messageOf(parseEditTxNote({ body: 'note' }, undefined)).should.equal('Required argument: txid missing.');
      messageOf(parseEditTxNote({ txid, body: 'note' }, undefined)).should.equal('Required argument: txid missing.');
      messageOf(parseEditTxNote({ body: 'note' }, '')).should.equal('Invalid txid');
    });

    for (const body of [1, true, ['note'], { $ne: null }]) {
      it(`should reject body=${JSON.stringify(body)}`, function() {
        messageOf(parseEditTxNote({ body }, txid)).should.equal('Invalid body');
      });
    }

    // Request bodies that are not objects. Over HTTP, the JSON middleware passes only objects and
    // arrays, and the service refused an array with this message before the route spread the body.
    for (const input of [[{ body: 'updated note' }], [], ['note'], 'note', 1, true, null, undefined]) {
      it(`should refuse the request body ${JSON.stringify(input)}`, function() {
        messageOf(parseEditTxNote(input, txid)).should.equal('Required argument: txid missing.');
      });
    }
  });

  describe('parseTxNotesQuery', function() {
    it('should omit a missing or blank timestamp', function() {
      dataOf(parseTxNotesQuery({})).should.deep.equal({});
      dataOf(parseTxNotesQuery({ minTs: '' })).should.deep.equal({});
      dataOf(parseTxNotesQuery({ minTs: ' \t ' })).should.deep.equal({});
    });

    it('should return only the numeric timestamp, including zero and fractional seconds', function() {
      dataOf(parseTxNotesQuery({ minTs: '0', extra: 'ignored' })).should.deep.equal({ minTs: 0 });
      dataOf(parseTxNotesQuery({ minTs: '1767225600' })).should.deep.equal({ minTs: 1767225600 });
      dataOf(parseTxNotesQuery({ minTs: '1767225600.5' })).should.deep.equal({ minTs: 1767225600.5 });
    });

    it('should preserve the finite numeric formats accepted by the original handler', function() {
      for (const [minTs, expected] of [
        ['-5', -5], [' 60 ', 60], ['1.', 1], ['.5', 0.5], ['1e3', 1000], ['0x10', 16]
      ]) {
        dataOf(parseTxNotesQuery({ minTs })).should.deep.equal({ minTs: expected });
      }
    });

    it('should accept a long timestamp that reads as a finite number', function() {
      const minTs = '9'.repeat(308);
      dataOf(parseTxNotesQuery({ minTs })).should.deep.equal({ minTs: 1e308 });
      dataOf(parseTxNotesQuery({ minTs: '1.5' + '0'.repeat(400) })).should.deep.equal({ minTs: 1.5 });
    });

    for (const minTs of [
      'abc', '60s', 'NaN', 'Infinity', '1e309', '9'.repeat(309), OVERFLOW_DIGITS, ['60'], { $gt: '' }
    ]) {
      it(`should reject minTs=${JSON.stringify(minTs).slice(0, 24)}`, function() {
        messageOf(parseTxNotesQuery({ minTs })).should.equal('Invalid minTs');
      });
    }
  });

  describe('parseClearCacheQuery', function() {
    it('should accept a token address, an empty one, and none', function() {
      dataOf(parseClearCacheQuery({}));
      dataOf(parseClearCacheQuery({ tokenAddress: '', extra: true })).should.deep.equal({});
      dataOf(parseClearCacheQuery({ tokenAddress: '0xabc', extra: 'discard' })).should.deep.equal({ tokenAddress: '0xabc' });
    });

    it('should reject a repeated or nested token address', function() {
      messageOf(parseClearCacheQuery({ tokenAddress: ['a', 'b'] })).should.equal('Invalid tokenAddress');
      messageOf(parseClearCacheQuery({ tokenAddress: { $ne: null } })).should.equal('Invalid tokenAddress');
    });
  });
});

describe('Maintenance routes validation', function() {
  type Handler = (req: any, res: any) => unknown;

  const SERVICE_METHODS = ['startScan', 'getTxNote', 'editTxNote', 'getTxNotes'];

  function stubServer(props: object = {}) {
    const server: any = { copayerIsSupportStaff: false, ...props };
    for (const method of SERVICE_METHODS) {
      server[method] = sinon.stub().callsArgWith(1, null, {});
    }
    server.clearWalletCache = sinon.stub().resolves(true);
    return server;
  }

  /** A response whose `sent` promise settles once the handler has written a body or status. */
  function stubResponse() {
    let onSent: () => void;
    const sent = new Promise<void>(resolve => { onSent = resolve; });
    const response: any = {
      sent,
      status: sinon.stub().returnsThis(),
      json: sinon.stub().callsFake(() => { onSent(); return response; }),
      sendStatus: sinon.stub().callsFake(() => { onSent(); return response; }),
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

  let runStats: sinon.SinonStub;

  beforeEach(function() {
    runStats = sinon.stub(Stats.prototype, 'run').callsArgWith(0, null, {});
  });

  afterEach(function() {
    sinon.restore();
  });

  async function call(method: string, path: string, req: any, serverProps?: object) {
    const router = express.Router();
    const server = stubServer(serverProps);
    const context = {
      returnError: errorHelper(),
      setPublicCache: sinon.stub(),
      getServerWithAuth: sinon.stub().callsFake((...args) => args[args.length - 1](server))
    };
    registerMaintenanceRoutes(router, context);
    const response = stubResponse();
    handlerFor(router, method, path)({ query: {}, params: {}, body: {}, headers: {}, ...req }, response);
    await response.sent;
    return { server, response, context };
  }

  const requests: Array<[string, string, string, any, string]> = [
    ['post', '/v1/addresses/scan/', 'startScan', { body: { includeCopayerBranches: 'true' } }, 'Invalid includeCopayerBranches'],
    ['post', '/v1/addresses/scan/', 'startScan', { body: { startIdx: -1 } }, 'Invalid startIdx'],
    ['post', '/v1/addresses/scan/', 'startScan', { body: { startIdx: { $gt: 0 } } }, 'Invalid startIdx'],
    ['post', '/v1/addresses/scan/', 'startScan', { body: { startIdx: MAX_START + 1 } }, 'Invalid startIdx'],
    ['post', '/v1/addresses/scan/', 'startScan', { body: { startIdx: 2 ** 31 } }, 'Invalid startIdx'],
    ['post', '/v1/addresses/scan/', 'startScan', { body: { startIdx: String(MAX_START + 1) } }, 'Invalid startIdx'],
    ['post', '/v1/addresses/scan/', 'startScan', { body: { startIdx: String(2 ** 32) } }, 'Invalid startIdx'],
    ['post', '/v1/addresses/scan/', 'startScan', { body: { startIdx: OVERFLOW_DIGITS } }, 'Invalid startIdx'],
    ['get', '/v1/stats/', 'run', { query: { network: ['livenet', 'testnet'] } }, 'Invalid network'],
    ['get', '/v1/stats/', 'run', { query: { coin: { $regex: '.*' } } }, 'Invalid coin'],
    ['get', '/v1/stats/', 'run', { query: { from: ['2026-01-01'] } }, 'Invalid from'],
    ['get', '/v1/stats/', 'run', { query: { to: { $gt: '' } } }, 'Invalid to'],
    ['get', '/v1/txnotes/:txid', 'getTxNote', { params: {} }, 'Required argument: txid missing.'],
    ['get', '/v1/txnotes/:txid', 'getTxNote', { params: { txid: '' } }, 'Invalid txid'],
    ['put', '/v1/txnotes/:txid/', 'editTxNote', { params: {}, body: { txid } }, 'Required argument: txid missing.'],
    ['put', '/v1/txnotes/:txid/', 'editTxNote', { params: { txid: '' }, body: { txid } }, 'Invalid txid'],
    ['put', '/v1/txnotes/:txid/', 'editTxNote', { params: { txid }, body: { body: { $ne: null } } }, 'Invalid body'],
    ['put', '/v1/txnotes/:txid/', 'editTxNote', { params: { txid }, body: [{ body: 'updated note' }] }, 'Required argument: txid missing.'],
    ['put', '/v1/txnotes/:txid/', 'editTxNote', { params: { txid }, body: [] }, 'Required argument: txid missing.'],
    // Handler input only: an empty HTTP body reaches the handler as {}, which clears the note.
    ['put', '/v1/txnotes/:txid/', 'editTxNote', { params: { txid }, body: undefined }, 'Required argument: txid missing.'],
    ['get', '/v1/txnotes/', 'getTxNotes', { query: { minTs: 'abc' } }, 'Invalid minTs'],
    ['get', '/v1/txnotes/', 'getTxNotes', { query: { minTs: ['1', '2'] } }, 'Invalid minTs'],
    ['get', '/v1/txnotes/', 'getTxNotes', { query: { minTs: OVERFLOW_DIGITS } }, 'Invalid minTs'],
    ['post', '/v1/clearcache/', 'clearWalletCache', { query: { tokenAddress: ['a', 'b'] } }, 'Invalid tokenAddress']
  ];

  for (const [method, path, serviceMethod, req, message] of requests) {
    it(`should answer ${method.toUpperCase()} ${path} with 400 before ${serviceMethod} for ${JSON.stringify(req).slice(0, 120)}`, async function() {
      const { server, response, context } = await call(method, path, req);

      response.status.calledOnceWithExactly(400).should.equal(true);
      response.json.calledOnceWithExactly({ code: 'BADREQUEST', message }).should.equal(true);
      (serviceMethod === 'run' ? runStats : server[serviceMethod]).called.should.equal(false);
      context.setPublicCache.called.should.equal(false);
    });
  }

  describe('POST /v1/addresses/scan/', function() {
    it('should pass only the copayer branch flag to other copayers', async function() {
      const body = { includeCopayerBranches: true, startIdx: 10, startingStep: 1 };
      const { server, response } = await call('post', '/v1/addresses/scan/', { body });
      server.startScan.firstCall.args[0].should.deep.equal({ includeCopayerBranches: true });
      response.json.calledOnceWithExactly({}).should.equal(true);
      body.should.deep.equal({ includeCopayerBranches: true, startIdx: 10, startingStep: 1 });
    });

    it('should pass the start index, as a number, to support staff', async function() {
      for (const [startIdx, expected] of [[10, 10], ['10', 10], [0, 0], [MAX_START, MAX_START], [String(MAX_START), MAX_START]]) {
        const { server } = await call('post', '/v1/addresses/scan/', { body: { startIdx } }, { copayerIsSupportStaff: true });
        server.startScan.firstCall.args[0].should.deep.equal({ startIdx: expected });
      }
    });

    it('should refuse an out-of-range start index from support staff before scanning', async function() {
      for (const startIdx of [MAX_START + 1, String(MAX_START + 1), OVERFLOW_DIGITS]) {
        const { server, response } = await call('post', '/v1/addresses/scan/', { body: { startIdx } }, { copayerIsSupportStaff: true });
        response.status.calledOnceWithExactly(400).should.equal(true);
        response.json.calledOnceWithExactly({ code: 'BADREQUEST', message: 'Invalid startIdx' }).should.equal(true);
        server.startScan.called.should.equal(false);
      }
    });

    it('should scan with no options for an empty, missing or null-filled body', async function() {
      for (const body of [{}, undefined, { includeCopayerBranches: null, startIdx: null }]) {
        const { server } = await call('post', '/v1/addresses/scan/', { body }, { copayerIsSupportStaff: true });
        server.startScan.firstCall.args[0].should.deep.equal({});
      }
    });
  });

  describe('GET /v1/stats/', function() {
    it('should pass the given filters to Stats', async function() {
      const query = { coin: 'eth', network: 'testnet', from: '2026-01-01', to: '2026-02-01' };
      const { response, context } = await call('get', '/v1/stats/', { query });
      const stats = runStats.firstCall.thisValue;
      stats.coin.should.equal('eth');
      stats.network.should.equal('testnet');
      stats.from.should.equal('2026-01-01');
      stats.to.should.equal('2026-02-01');
      context.setPublicCache.calledOnce.should.equal(true);
      response.json.calledOnceWithExactly({}).should.equal(true);
    });

    it('should leave empty filters to the Stats defaults', async function() {
      await call('get', '/v1/stats/', { query: { coin: '', network: '' } });
      const stats = runStats.firstCall.thisValue;
      stats.coin.should.equal('btc');
      stats.network.should.equal('livenet');
    });
  });

  describe('tx notes', function() {
    it('should look up the note of the route txid', async function() {
      const { server } = await call('get', '/v1/txnotes/:txid', { params: { txid }, body: { txid: 'body' } });
      server.getTxNote.firstCall.args[0].should.deep.equal({ txid });
    });

    it('should edit the note of the route txid, keeping a null body, without changing the request', async function() {
      const body = { txid: 'other', body: null, extra: true };
      const { server, response } = await call('put', '/v1/txnotes/:txid/', { params: { txid }, body });
      server.editTxNote.firstCall.args[0].should.deep.equal({ txid, body: null });
      response.json.calledOnceWithExactly({}).should.equal(true);
      body.should.deep.equal({ txid: 'other', body: null, extra: true });
    });

    it('should edit a note whose contents are left out, empty or null', async function() {
      for (const [body, expected] of [[{}, { txid }], [{ body: '' }, { txid, body: '' }], [{ body: null }, { txid, body: null }]]) {
        const { server } = await call('put', '/v1/txnotes/:txid/', { params: { txid }, body });
        server.editTxNote.firstCall.args[0].should.deep.equal(expected);
      }
    });

    it('should pass minTs as a number, and leave out a blank one', async function() {
      for (const [query, expected] of [
        [{}, {}],
        [{ minTs: '' }, {}],
        [{ minTs: '   ' }, {}],
        [{ minTs: '0' }, { minTs: 0 }],
        [{ minTs: ' 1e3 ' }, { minTs: 1000 }],
        [{ minTs: '1767225600' }, { minTs: 1767225600 }],
        [{ minTs: '1.5' }, { minTs: 1.5 }]
      ]) {
        const { server } = await call('get', '/v1/txnotes/', { query });
        server.getTxNotes.firstCall.args[0].should.deep.equal(expected);
      }
    });
  });

  describe('POST /v1/clearcache/', function() {
    it('should clear the given token cache, or the wallet cache', async function() {
      for (const [query, expected] of [
        [{ tokenAddress: '0xabc' }, { tokenAddress: '0xabc' }],
        [{ tokenAddress: '' }, {}],
        [{ other: 'x' }, {}]
      ]) {
        const { server, response } = await call('post', '/v1/clearcache/', { query });
        server.clearWalletCache.firstCall.args[0].should.deep.equal(expected);
        response.sendStatus.calledOnceWithExactly(200).should.equal(true);
      }
    });
  });

  describe('tx note bodies over HTTP', function() {
    // Runs the request through the JSON middleware, which hands the route {} when there is no body.
    async function put(send: (test: supertest.Test) => supertest.Test) {
      const server = stubServer();
      const router = express.Router();
      registerMaintenanceRoutes(router, {
        returnError: errorHelper(),
        setPublicCache: sinon.stub(),
        getServerWithAuth: sinon.stub().callsFake((...args) => args[args.length - 1](server))
      });
      const app = express();
      app.use(express.json());
      app.use(router);
      const res = await send(supertest(app).put(`/v1/txnotes/${txid}/`));
      return { server, res };
    }

    it('should clear the note for a request with no body', async function() {
      for (const send of [
        (test: supertest.Test) => test,
        (test: supertest.Test) => test.set('Content-Type', 'application/json')
      ]) {
        const { server, res } = await put(send);
        res.status.should.equal(200);
        server.editTxNote.firstCall.args[0].should.deep.equal({ txid });
      }
    });

    it('should refuse a JSON array body without editing the note', async function() {
      const { server, res } = await put(test => test.send([{ body: 'updated note' }]));
      res.status.should.equal(400);
      res.body.should.deep.equal({ code: 'BADREQUEST', message: 'Required argument: txid missing.' });
      server.editTxNote.called.should.equal(false);
    });
  });

  describe('authorization before validation', function() {
    // These use the real getServerWithAuth, so the auth checks run exactly as they do in the app.
    const protectedRequests: Array<[string, string, string, any]> = [
      ['post', '/v1/addresses/scan/', 'startScan', { body: { startIdx: -1 } }],
      ['post', '/v1/addresses/scan/', 'startScan', { body: { startIdx: OVERFLOW_DIGITS } }],
      ['get', '/v1/txnotes/:txid', 'getTxNote', { params: { txid: '' } }],
      ['put', '/v1/txnotes/:txid/', 'editTxNote', { params: { txid: '' } }],
      ['put', '/v1/txnotes/:txid/', 'editTxNote', { params: { txid }, body: [{ body: 'updated note' }] }],
      ['get', '/v1/txnotes/', 'getTxNotes', { query: { minTs: 'abc' } }],
      ['post', '/v1/clearcache/', 'clearWalletCache', { query: { tokenAddress: ['a', 'b'] } }]
    ];

    for (const [method, path, serviceMethod, req] of protectedRequests) {
      it(`should require credentials on ${method.toUpperCase()} ${path} before reading malformed input`, async function() {
        const server = stubServer();
        const getInstanceWithAuth = sinon.stub(WalletService, 'getInstanceWithAuth').callsFake((_auth, cb) => cb(null!, server));
        const router = express.Router();
        const returnError = errorHelper();
        const helpers = createRouteHelpers(returnError);
        registerMaintenanceRoutes(router, {
          returnError,
          setPublicCache: helpers.setPublicCache,
          getServerWithAuth: helpers.getServerWithAuth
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
