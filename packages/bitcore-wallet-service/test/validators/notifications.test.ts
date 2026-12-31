'use strict';

import { Utils as CWCUtils } from '@bitpay-labs/crypto-wallet-core';
import * as chai from 'chai';
import 'chai/register-should';
import express from 'express';
import sinon from 'sinon';
import { Common } from '../../src/lib/common';
import { ClientError } from '../../src/lib/errors/clienterror';
import { Errors } from '../../src/lib/errors/errordefinitions';
import { createRouteHelpers } from '../../src/lib/routes/context';
import { ApiErrorHelper } from '../../src/lib/routes/helpers/error';
import { registerNotificationRoutes } from '../../src/lib/routes/notifications';
import { WalletService } from '../../src/lib/server';
import type { ParseResult } from '../../src/lib/validators/helpers';
import {
  parseNotificationsQuery,
  parsePushNotificationsBrazeSubscribe,
  parsePushNotificationsBrazeUnsubscribe,
  parsePushNotificationsSubscribe,
  parsePushNotificationsUnsubscribe,
  parseTxConfirmationRef,
  parseTxConfirmationSubscribe
} from '../../src/lib/validators/notifications';

const should = chai.should();
const { Defaults } = Common;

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
const evmTxid = '0x' + 'B'.repeat(64);
const upperPrefixTxid = '0X' + 'c'.repeat(64);
const INVALID_TXID = 'Invalid transaction ID.';
const BATCH_SIZE = `Provide between 1 and ${Defaults.MAX_TX_CONFIRMATION_SUBS_PER_REQUEST} transaction IDs.`;

const tokenSub = { token: 'DEVICE_TOKEN', packageName: 'com.wallet', platform: 'Android', walletId: '123' };
const brazeSub = { externalUserId: 'braze-user', packageName: 'com.wallet', platform: 'iOS', walletId: '123' };
const SUBSCRIPTIONS: Array<[string, (input: unknown) => ParseResult<object>, object, string]> = [
  ['parsePushNotificationsSubscribe', parsePushNotificationsSubscribe, tokenSub, 'token'],
  ['parsePushNotificationsBrazeSubscribe', parsePushNotificationsBrazeSubscribe, brazeSub, 'externalUserId']
];

describe('Notification route validators', function() {
  describe('parseNotificationsQuery', function() {
    it('should accept a numeric timeSpan, an empty one, and a notification id', function() {
      dataOf(parseNotificationsQuery({}));
      dataOf(parseNotificationsQuery({ timeSpan: '60' }));
      dataOf(parseNotificationsQuery({ timeSpan: '0' }));
      dataOf(parseNotificationsQuery({ timeSpan: '1.5' })).should.have.property('minTs');
      dataOf(parseNotificationsQuery({ timeSpan: '' }));
      dataOf(parseNotificationsQuery({ notificationId: '000017356800000000' }));
    });

    for (const timeSpan of ['abc', '-5', '-1.5', '1.', '.5', '1e3', ' 60', ['60'], { $gt: '' }]) {
      it(`should reject timeSpan=${JSON.stringify(timeSpan)}`, function() {
        messageOf(parseNotificationsQuery({ timeSpan })).should.equal('Invalid timeSpan');
      });
    }

    it('should reject a repeated or nested notificationId', function() {
      messageOf(parseNotificationsQuery({ notificationId: ['1', '2'] })).should.equal('Invalid notificationId');
      messageOf(parseNotificationsQuery({ notificationId: { $gt: '' } })).should.equal('Invalid notificationId');
    });
  });

  for (const [name, parse, body, idField] of SUBSCRIPTIONS) {
    describe(name, function() {
      it('should accept every stored field, or the id alone', function() {
        dataOf(parse(body)).should.deep.equal(body);
        dataOf(parse({ [idField]: body[idField] })).should.deep.equal({ [idField]: body[idField] });
      });

      it('should omit fields the service ignores', function() {
        dataOf(parse({ ...body, type: 'ios' })).should.deep.equal(body);
      });

      it('should drop null fields without changing the input', function() {
        const input = { ...body, packageName: null, walletId: null };
        dataOf(parse(input)).should.deep.equal({ [idField]: body[idField], platform: body['platform'] });
        chai.expect(input.walletId).to.equal(null);
      });

      it(`should require a non-empty ${idField}`, function() {
        messageOf(parse({ ...body, [idField]: undefined })).should.equal(`Required argument: ${idField} missing.`);
        messageOf(parse({ ...body, [idField]: null })).should.equal(`Required argument: ${idField} missing.`);
        messageOf(parse({ ...body, [idField]: '' })).should.equal(`Invalid ${idField}`);
      });

      for (const field of [idField, 'packageName', 'platform', 'walletId']) {
        for (const value of [1, true, ['x'], { $ne: null }]) {
          it(`should reject ${field}=${JSON.stringify(value)}`, function() {
            messageOf(parse({ ...body, [field]: value })).should.equal(`Invalid ${field}`);
          });
        }
      }

      it('should reject a body that is not an object', function() {
        for (const input of [undefined, null, 'token', [body]]) {
          should.exist(messageOf(parse(input)));
        }
      });
    });
  }

  describe('subscription refs', function() {
    const REFS: Array<[(input: unknown) => ParseResult<object>, string]> = [
      [parsePushNotificationsUnsubscribe, 'token'],
      [parsePushNotificationsBrazeUnsubscribe, 'externalUserId'],
      [parseTxConfirmationRef, 'txid']
    ];

    for (const [parse, field] of REFS) {
      it(`should accept any non-empty ${field}`, function() {
        dataOf(parse({ [field]: 'abc' })).should.deep.equal({ [field]: 'abc' });
      });

      it(`should reject a missing, empty or non-string ${field}`, function() {
        messageOf(parse({})).should.equal(`Required argument: ${field} missing.`);
        messageOf(parse({ [field]: '' })).should.equal(`Invalid ${field}`);
        messageOf(parse({ [field]: ['abc'] })).should.equal(`Invalid ${field}`);
        messageOf(parse({ [field]: { $ne: null } })).should.equal(`Invalid ${field}`);
      });
    }
  });

  describe('parseTxConfirmationSubscribe', function() {
    it('should accept one id or a batch, with either id format', function() {
      dataOf(parseTxConfirmationSubscribe({ txid })).should.deep.equal({ txid });
      dataOf(parseTxConfirmationSubscribe({ txid: evmTxid })).should.deep.equal({ txid: evmTxid });
      dataOf(parseTxConfirmationSubscribe({ txid: [txid, evmTxid, txid] })).should.deep.equal({ txid: [txid, evmTxid, txid] });
    });

    it('should accept an uppercase 0X prefix, alone or in a batch, keeping its case', function() {
      dataOf(parseTxConfirmationSubscribe({ txid: upperPrefixTxid })).should.deep.equal({ txid: upperPrefixTxid });
      dataOf(parseTxConfirmationSubscribe({ txid: [txid, upperPrefixTxid] })).should.deep.equal({ txid: [txid, upperPrefixTxid] });
    });

    it('should accept a batch at the size limit', function() {
      const txids = Array(Defaults.MAX_TX_CONFIRMATION_SUBS_PER_REQUEST).fill(txid);
      dataOf(parseTxConfirmationSubscribe({ txid: txids })).txid.should.equal(txids);
    });

    it('should accept a numeric amount as given, and drop a null one', function() {
      const large = '123456789012345678901234567890';
      for (const amount of [
        123, 0, -5, 1.5, '123', '0', '-5', '0.00012', large, '', '1e18', '1E+21', '1.5e-3', '-1e3', '0x5f5e100', '0X5F5E100'
      ]) {
        dataOf(parseTxConfirmationSubscribe({ txid, amount })).should.deep.equal({ txid, amount });
      }
      dataOf(parseTxConfirmationSubscribe({ txid, amount: null })).should.deep.equal({ txid });
    });

    it('should accept an amount as proposals report it with numberFormat=hex', function() {
      const amount = CWCUtils.toHex(100000000);
      dataOf(parseTxConfirmationSubscribe({ txid, amount })).should.deep.equal({ txid, amount });
    });

    it('should require a txid', function() {
      messageOf(parseTxConfirmationSubscribe({})).should.equal('Required argument: txid missing.');
      messageOf(parseTxConfirmationSubscribe({ txid: null })).should.equal('Required argument: txid missing.');
    });

    for (const input of [
      '', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), '0x' + 'a'.repeat(63), '0X' + 'a'.repeat(63), '0y' + txid, ` ${txid}`,
      1, true, { $ne: null }
    ]) {
      it(`should reject the id ${JSON.stringify(input)}`, function() {
        messageOf(parseTxConfirmationSubscribe({ txid: input })).should.equal(INVALID_TXID);
        messageOf(parseTxConfirmationSubscribe({ txid: [txid, input] })).should.equal(INVALID_TXID);
      });
    }

    it('should reject a null or nested id in a batch', function() {
      messageOf(parseTxConfirmationSubscribe({ txid: [txid, null] })).should.equal(INVALID_TXID);
      messageOf(parseTxConfirmationSubscribe({ txid: [[txid]] })).should.equal(INVALID_TXID);
    });

    it('should reject an empty or oversized batch, checking its size before its ids', function() {
      const max = Defaults.MAX_TX_CONFIRMATION_SUBS_PER_REQUEST;
      messageOf(parseTxConfirmationSubscribe({ txid: [] })).should.equal(BATCH_SIZE);
      messageOf(parseTxConfirmationSubscribe({ txid: Array(max + 1).fill(txid) })).should.equal(BATCH_SIZE);
      messageOf(parseTxConfirmationSubscribe({ txid: [...Array(max).fill(txid), 'bad'] })).should.equal(BATCH_SIZE);
      messageOf(parseTxConfirmationSubscribe({ txid: [], amount: 'abc' })).should.equal(BATCH_SIZE);
    });

    it('should not read the ids of an oversized batch', function() {
      const ids = Array(Defaults.MAX_TX_CONFIRMATION_SUBS_PER_REQUEST + 1).fill(txid);
      const read = sinon.spy();
      Object.defineProperty(ids, 0, { get() { read(); return txid; } });
      messageOf(parseTxConfirmationSubscribe({ txid: ids })).should.equal(BATCH_SIZE);
      read.called.should.equal(false);
    });

    for (const amount of [
      true, ['1'], { $gt: 0 }, 'abc', '12abc', ' 12', '1.', '.5', '+1', 'e3', '1e', '1e+', '0x', '0xg1', '-0x10', '0x1.5',
      'Infinity', 'NaN'
    ]) {
      it(`should reject amount=${JSON.stringify(amount)}`, function() {
        messageOf(parseTxConfirmationSubscribe({ txid, amount })).should.equal('Invalid amount');
      });
    }

    it('should reject a body that is not an object', function() {
      for (const input of [undefined, null, txid, [txid], [{ txid }]]) {
        should.exist(messageOf(parseTxConfirmationSubscribe(input)));
      }
    });
  });
});

describe('Notification routes validation', function() {
  type Handler = (req: any, res: any) => unknown;

  const SERVICE_METHODS = [
    'getNotifications', 'pushNotificationsSubscribe', 'pushNotificationsBrazeSubscribe', 'pushNotificationsUnsubscribe',
    'pushNotificationsBrazeUnsubscribe', 'txConfirmationSubscribe', 'txConfirmationUnsubscribe'
  ];

  function stubServer() {
    const server: any = {};
    for (const method of SERVICE_METHODS) {
      server[method] = sinon.stub().callsArgWith(1, null, []);
    }
    return server;
  }

  /** A response whose `sent` promise settles once the handler has written a body. */
  function stubResponse() {
    let onSent: () => void;
    const sent = new Promise<void>(resolve => { onSent = resolve; });
    const response: any = {
      sent,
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

  async function call(method: string, path: string, req: any) {
    const router = express.Router();
    const server = stubServer();
    const context = {
      returnError: errorHelper(),
      logDeprecated: sinon.stub(),
      getServerWithAuth: sinon.stub().callsFake((...args) => args[args.length - 1](server))
    };
    registerNotificationRoutes(router, context);
    const response = stubResponse();
    await handlerFor(router, method, path)({ query: {}, params: {}, body: {}, headers: {}, ...req }, response);
    return { server, response, context };
  }

  const requests: Array<[string, string, string, any, string]> = [
    ['get', '/v1/notifications/', 'getNotifications', { query: { timeSpan: 'abc' } }, 'Invalid timeSpan'],
    ['get', '/v1/notifications/', 'getNotifications', { query: { timeSpan: '-1.5' } }, 'Invalid timeSpan'],
    ['get', '/v1/notifications/', 'getNotifications', { query: { notificationId: ['1', '2'] } }, 'Invalid notificationId'],
    ['post', '/v1/pushnotifications/subscriptions/', 'pushNotificationsSubscribe', { body: {} }, 'Required argument: token missing.'],
    ['post', '/v1/pushnotifications/subscriptions/', 'pushNotificationsSubscribe', { body: { token: { $ne: null } } }, 'Invalid token'],
    ['post', '/v1/pushnotifications/subscriptions/', 'pushNotificationsSubscribe', { body: { token: 't', walletId: 1 } }, 'Invalid walletId'],
    ['post', '/v2/pushnotifications/subscriptions/', 'pushNotificationsBrazeSubscribe', { body: {} }, 'Required argument: externalUserId missing.'],
    ['post', '/v2/pushnotifications/subscriptions/', 'pushNotificationsBrazeSubscribe', { body: { externalUserId: '' } }, 'Invalid externalUserId'],
    ['post', '/v2/pushnotifications/subscriptions/', 'pushNotificationsBrazeSubscribe', { body: { externalUserId: 'u', platform: ['x'] } }, 'Invalid platform'],
    ['delete', '/v2/pushnotifications/subscriptions/:token', 'pushNotificationsUnsubscribe', { params: {} }, 'Required argument: token missing.'],
    ['delete', '/v2/pushnotifications/subscriptions/:token', 'pushNotificationsUnsubscribe', { params: { token: '' } }, 'Invalid token'],
    ['delete', '/v3/pushnotifications/subscriptions/:externalUserId', 'pushNotificationsBrazeUnsubscribe', { params: {} }, 'Required argument: externalUserId missing.'],
    ['delete', '/v3/pushnotifications/subscriptions/:externalUserId', 'pushNotificationsBrazeUnsubscribe', { params: { externalUserId: '' } }, 'Invalid externalUserId'],
    ['post', '/v1/txconfirmations/', 'txConfirmationSubscribe', { body: {} }, 'Required argument: txid missing.'],
    ['post', '/v1/txconfirmations/', 'txConfirmationSubscribe', { body: { txid: 'abc' } }, INVALID_TXID],
    ['post', '/v1/txconfirmations/', 'txConfirmationSubscribe', { body: { txid: [] } }, BATCH_SIZE],
    ['post', '/v1/txconfirmations/', 'txConfirmationSubscribe', { body: { txid, amount: true } }, 'Invalid amount'],
    ['post', '/v1/txconfirmations/', 'txConfirmationSubscribe', { body: { txid, amount: 'abc' } }, 'Invalid amount'],
    ['delete', '/v1/txconfirmations/:txid', 'txConfirmationUnsubscribe', { params: {} }, 'Required argument: txid missing.'],
    ['delete', '/v1/txconfirmations/:txid', 'txConfirmationUnsubscribe', { params: { txid: '' } }, 'Invalid txid']
  ];

  for (const [method, path, serviceMethod, req, message] of requests) {
    it(`should answer ${method.toUpperCase()} ${path} with 400 before ${serviceMethod} for ${JSON.stringify(req)}`, async function() {
      const { server, response } = await call(method, path, req);

      response.status.calledOnceWithExactly(400).should.equal(true);
      response.json.calledOnceWithExactly({ code: 'BADREQUEST', message }).should.equal(true);
      server[serviceMethod].called.should.equal(false);
    });
  }

  describe('GET /v1/notifications/', function() {
    const now = 1_700_000_000_000;

    beforeEach(function() {
      sinon.useFakeTimers({ now, toFake: ['Date'] });
    });

    afterEach(function() {
      sinon.restore();
    });

    async function optsFor(query: object) {
      const { server, response, context } = await call('get', '/v1/notifications/', { query });
      context.getServerWithAuth.firstCall.args[2].should.deep.equal({ allowSession: true });
      response.json.calledOnceWithExactly([]).should.equal(true);
      return server.getNotifications.firstCall.args[0];
    }

    it('should look back the default time span when none or an empty one is given', async function() {
      for (const query of [{}, { timeSpan: '' }]) {
        (await optsFor(query)).should.deep.equal({ minTs: now - Defaults.NOTIFICATIONS_TIMESPAN * 1000 });
      }
    });

    it('should look back the given time span, up to the maximum', async function() {
      (await optsFor({ timeSpan: '300' })).should.deep.equal({ minTs: now - 300 * 1000 });
      (await optsFor({ timeSpan: '1.5' })).should.deep.equal({ minTs: now - 1500 });
      (await optsFor({ timeSpan: '0' })).should.deep.equal({ minTs: now });
      const tooLong = String(Defaults.MAX_NOTIFICATIONS_TIMESPAN + 1);
      (await optsFor({ timeSpan: tooLong })).should.deep.equal({ minTs: now - Defaults.MAX_NOTIFICATIONS_TIMESPAN * 1000 });
    });

    it('should pass a notification id, and leave out an empty one', async function() {
      (await optsFor({ notificationId: '000017356800000000' })).should.deep.equal({
        minTs: now - Defaults.NOTIFICATIONS_TIMESPAN * 1000,
        notificationId: '000017356800000000'
      });
      (await optsFor({ notificationId: '' })).should.not.have.property('notificationId');
    });
  });

  it('should pass validated subscription bodies to the service without changing the request', async function() {
    for (const [path, serviceMethod, body, nulled, expected] of [
      ['/v1/pushnotifications/subscriptions/', 'pushNotificationsSubscribe', { ...tokenSub, walletId: null }, 'walletId', { token: 'DEVICE_TOKEN', packageName: 'com.wallet', platform: 'Android' }],
      ['/v2/pushnotifications/subscriptions/', 'pushNotificationsBrazeSubscribe', { ...brazeSub, walletId: null }, 'walletId', { externalUserId: 'braze-user', packageName: 'com.wallet', platform: 'iOS' }],
      ['/v1/txconfirmations/', 'txConfirmationSubscribe', { txid: [txid, upperPrefixTxid], amount: null }, 'amount', { txid: [txid, upperPrefixTxid] }]
    ] as const) {
      const { server, response } = await call('post', path, { body: { ...body, extra: true } });
      server[serviceMethod].firstCall.args[0].should.deep.equal(expected);
      response.json.calledOnceWithExactly({ ok: true }).should.equal(true);
      chai.expect(body[nulled]).to.equal(null);
    }
  });

  it('should pass only the route parameter to the unsubscribe routes', async function() {
    for (const [path, serviceMethod, params] of [
      ['/v2/pushnotifications/subscriptions/:token', 'pushNotificationsUnsubscribe', { token: 'DEVICE_TOKEN' }],
      ['/v3/pushnotifications/subscriptions/:externalUserId', 'pushNotificationsBrazeUnsubscribe', { externalUserId: 'braze-user' }],
      ['/v1/txconfirmations/:txid', 'txConfirmationUnsubscribe', { txid }]
    ] as const) {
      const { server, response } = await call('delete', path, { params, body: { token: 'body', externalUserId: 'body', txid: 'body' } });
      server[serviceMethod].firstCall.args[0].should.deep.equal(params);
      response.json.calledOnceWithExactly({ ok: true }).should.equal(true);
    }
  });

  it('should keep the deprecated unsubscribe route on its placeholder token', async function() {
    const { server, context } = await call('delete', '/v1/pushnotifications/subscriptions/', { body: { token: { $ne: null } } });
    context.logDeprecated.calledOnce.should.equal(true);
    server.pushNotificationsUnsubscribe.firstCall.args[0].should.deep.equal({ token: 'dummy' });
  });

  describe('authorization before validation', function() {
    // These use the real getServerWithAuth, so the auth checks run exactly as they do in the app.
    const protectedRequests: Array<[string, string, string, any]> = [
      ['get', '/v1/notifications/', 'getNotifications', { query: { timeSpan: 'abc' } }],
      ['post', '/v1/pushnotifications/subscriptions/', 'pushNotificationsSubscribe', { body: {} }],
      ['post', '/v2/pushnotifications/subscriptions/', 'pushNotificationsBrazeSubscribe', { body: {} }],
      ['delete', '/v2/pushnotifications/subscriptions/:token', 'pushNotificationsUnsubscribe', { params: { token: '' } }],
      ['delete', '/v3/pushnotifications/subscriptions/:externalUserId', 'pushNotificationsBrazeUnsubscribe', { params: { externalUserId: '' } }],
      ['post', '/v1/txconfirmations/', 'txConfirmationSubscribe', { body: { txid: [] } }],
      ['delete', '/v1/txconfirmations/:txid', 'txConfirmationUnsubscribe', { params: { txid: '' } }]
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
        registerNotificationRoutes(router, {
          returnError,
          logDeprecated: sinon.stub(),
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
