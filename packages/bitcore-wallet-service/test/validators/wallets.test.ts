'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import express from 'express';
import sinon from 'sinon';
import { ClientError } from '../../src/lib/errors/clienterror';
import { createRouteHelpers } from '../../src/lib/routes/context';
import { ApiErrorHelper } from '../../src/lib/routes/helpers/error';
import { registerWalletRoutes } from '../../src/lib/routes/wallets';
import type { ParseResult } from '../../src/lib/validators/helpers';
import {
  parseAddAccess,
  parseAllWalletsStatusQuery,
  parseCreateWallet,
  parseFlagsQuery,
  parseJoinWallet,
  parseSavePreferences,
  parseWalletByIdentifierQuery,
  parseWalletsExist,
  parseWalletStatusV2Query,
  parseWalletStatusV3Query
} from '../../src/lib/validators/wallets';

const should = chai.should();

const ETH_ADDRESS = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const ARC_USDC = '0x3600000000000000000000000000000000000000';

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

describe('Wallet route validators', function() {
  describe('parseCreateWallet', function() {
    const valid = { name: 'my wallet', m: 1, n: 1, pubKey: 'pub' };

    it('should accept optional and unknown fields', function() {
      dataOf(parseCreateWallet({ ...valid, chain: 'btc', extra: true })).should.deep.equal({ ...valid, chain: 'btc' });
      dataOf(parseCreateWallet({ ...valid, id: '', coin: '', chain: '', network: '' }));
    });

    it('should drop null fields without changing the input', function() {
      const body = { ...valid, coin: null, hardwareSourcePublicKey: null };
      const input = dataOf(parseCreateWallet(body));
      input.name.should.equal(valid.name);
      input.should.not.have.property('coin');
      input.should.not.have.property('hardwareSourcePublicKey');
      chai.expect(body.coin).to.equal(null);
    });

    for (const field of ['name', 'm', 'n', 'pubKey']) {
      it(`should require ${field}`, function() {
        const { [field]: _omitted, ...rest } = valid as any;
        messageOf(parseCreateWallet(rest)).should.equal(`Required argument: ${field} missing.`);
      });
    }

    it('should reject an empty name', function() {
      messageOf(parseCreateWallet({ ...valid, name: '' })).should.equal('Invalid name');
    });

    for (const field of [
      'chain', 'coin', 'network', 'id', 'tssKeyId', 'tssKeygenCopayerId', 'name',
      'hardwareSourcePublicKey', 'clientDerivedPublicKey', 'pubKey'
    ]) {
      for (const value of [1, true, ['x'], { $regex: '.*' }]) {
        it(`should reject ${field}=${JSON.stringify(value)}`, function() {
          messageOf(parseCreateWallet({ ...valid, [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }

    for (const field of ['m', 'n', 'tssVersion']) {
      for (const value of ['1', [1], {}, true]) {
        it(`should reject ${field}=${JSON.stringify(value)}`, function() {
          messageOf(parseCreateWallet({ ...valid, [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }

    it('should reject a body that is not an object', function() {
      for (const body of [undefined, null, 'wallet', 1, []]) {
        should.exist(messageOf(parseCreateWallet(body)));
      }
    });
  });

  describe('parseAddAccess', function() {
    const valid = { copayerId: 'id', requestPubKey: 'key', signature: 'sig' };

    it('should accept optional restrictions as a string or a flat object of primitives', function() {
      for (const restrictions of [undefined, 'cannotProposeTXs', { cannotProposeTXs: true, limit: 1, tag: 'a' }]) {
        dataOf(parseAddAccess({ ...valid, name: 'access', restrictions }, valid.copayerId));
      }
    });

    for (const field of ['copayerId', 'requestPubKey', 'signature']) {
      it(`should require ${field}`, function() {
        const { [field]: _omitted, ...rest } = valid as any;
        messageOf(parseAddAccess(rest, rest.copayerId)).should.equal(`Required argument: ${field} missing.`);
      });
    }

    it('should reject wrongly typed fields', function() {
      let nested: any = ['x'];
      for (let i = 0; i < 200; i++) nested = [nested];
      for (const [field, value] of [
        ['requestPubKey', ['key']],
        ['signature', { r: 1 }],
        ['name', nested],
        ['name', { $gt: '' }],
        ['restrictions', nested],
        ['restrictions', ['a']],
        ['restrictions', { cannotProposeTXs: { $gt: '' } }]
      ] as const) {
        messageOf(parseAddAccess({ ...valid, [field]: value }, valid.copayerId)).should.match(new RegExp(`^Invalid ${field}`));
      }
    });

    it('should reject restriction keys that mongo or the BSON serializer treat specially', function() {
      for (const restrictions of [
        { _bsontype: 'x' },
        { toBSON: true },
        { $where: 1 },
        { 'a.b': true },
        { '': true },
        JSON.parse('{"__proto__": true}')
      ]) {
        messageOf(parseAddAccess({ ...valid, restrictions }, valid.copayerId)).should.equal('Invalid restrictions');
      }
    });
  });

  describe('parseJoinWallet', function() {
    const valid = { walletId: 'wallet', name: 'me', xPubKey: 'xpub', requestPubKey: 'key', copayerSignature: 'sig' };

    it('should accept optional and unknown fields', function() {
      dataOf(parseJoinWallet({
        ...valid, coin: 'btc', customData: 'data', dryRun: true, tssKeygenChain: 'eth',
        hardwareSourcePublicKey: 'hw', clientDerivedPublicKey: 'cd', extra: 1
      }, valid.walletId)).should.not.have.property('extra');
    });

    for (const field of ['walletId', 'name', 'xPubKey', 'requestPubKey', 'copayerSignature']) {
      it(`should require ${field}`, function() {
        const { [field]: _omitted, ...rest } = valid as any;
        messageOf(parseJoinWallet(rest, rest.walletId)).should.equal(`Required argument: ${field} missing.`);
      });
    }

    it('should reject an empty name', function() {
      messageOf(parseJoinWallet({ ...valid, name: '' }, valid.walletId)).should.equal('Invalid name');
    });

    it('should reject wrongly typed fields', function() {
      let nested: any = ['key'];
      for (let i = 0; i < 200; i++) nested = [nested];
      for (const [field, value] of [
        ['name', { a: 1 }],
        ['name', ['me']],
        ['xPubKey', { depth: 0 }],
        ['requestPubKey', ['key']],
        ['requestPubKey', nested],
        ['copayerSignature', { r: 1 }],
        ['hardwareSourcePublicKey', { $regex: '.*' }],
        ['clientDerivedPublicKey', ['key']],
        ['customData', { $gt: '' }],
        ['dryRun', 'yes']
      ] as const) {
        messageOf(parseJoinWallet({ ...valid, [field]: value }, valid.walletId)).should.equal(`Invalid ${field}`);
      }
    });
  });

  describe('parseSavePreferences', function() {
    it('should accept every preference, and falsy values the service skips', function() {
      dataOf(parseSavePreferences({
        email: 'dummy@dummy.com',
        language: 'es',
        unit: 'BIT',
        tokenAddresses: [ETH_ADDRESS],
        multisigEthInfo: [{ multisigContractAddress: ETH_ADDRESS, walletName: 'w', n: 2, m: 1, tokenAddresses: [ETH_ADDRESS] }],
        arcTokenAddresses: [ETH_ADDRESS],
        unknownPreference: 'ignored'
      }));
      dataOf(parseSavePreferences({ email: null, language: '', unit: null, tokenAddresses: null }));
      dataOf(parseSavePreferences({}));
    });

    it('should omit unrecognized preferences and nested multisig fields without editing the request', function() {
      const info = { multisigContractAddress: ETH_ADDRESS, walletName: 'w', m: 1, n: 2 };
      const input = { multisigEthInfo: [{ ...info, extra: 'ignored' }], extra: true, language: null };
      dataOf(parseSavePreferences(input)).should.deep.equal({ multisigEthInfo: [info], language: null });
      input.multisigEthInfo[0].extra.should.equal('ignored');
    });

    it('should reject invalid entries', function() {
      for (const [preferences, field] of [
        [{ email: ' ' }, 'email'],
        [{ email: 'dummy@' + new Array(50).fill('domain').join('') }, 'email'],
        [{ language: 'xxxxx' }, 'language'],
        [{ language: 123 }, 'language'],
        [{ unit: 'xxxxx' }, 'unit'],
        [{ tokenAddresses: ['hola'] }, 'tokenAddresses'],
        [{ tokenAddresses: 'not-an-array' }, 'tokenAddresses'],
        [{ multisigEthInfo: [{ multisigContractAddress: 'hola' }] }, 'multisigEthInfo'],
        [{ multisigEthInfo: [{ walletName: 'no address' }] }, 'multisigEthInfo'],
        [{ arcTokenAddresses: 'not-an-array' }, 'arcTokenAddresses'],
        [{ arcTokenAddresses: ['invalid'] }, 'arcTokenAddresses'],
        [{ arcTokenAddresses: [ETH_ADDRESS, ARC_USDC] }, 'arcTokenAddresses'],
        [{ solTokenAddresses: ['0x123'] }, 'solTokenAddresses']
      ] as const) {
        messageOf(parseSavePreferences(preferences)).should.contain(field);
      }
    });

    it('should reject a body that is not an object', function() {
      for (const body of [undefined, null, 'prefs', []]) {
        should.exist(messageOf(parseSavePreferences(body)));
      }
    });
  });

  it('should select only copayer identifiers and signatures from a wallet lookup', function() {
    const copayer = { copayerId: 'id', signature: 'signature' };
    const input = { copayers: [null, { copayerId: 1 }, { ...copayer, extra: 'ignored' }] };
    dataOf(parseWalletsExist(input)).should.deep.equal([copayer]);
  });

  describe('queries', function() {
    it('should accept the flags and options the routes read', function() {
      dataOf(parseWalletStatusV2Query({ includeExtendedInfo: '1', twoStep: '0' }));
      dataOf(parseWalletStatusV3Query({ includeExtendedInfo: '1', serverMessageArray: '1', tokenAddress: ETH_ADDRESS, numberFormat: 'hex' }));
      dataOf(parseWalletByIdentifierQuery({ walletCheck: 'true', includeExtendedInfo: '1', identifier: 'ignored' }, 'wallet'))
        .should.deep.equal({ lookup: { identifier: 'wallet', walletCheck: true }, status: { includeExtendedInfo: true } });
      dataOf(parseFlagsQuery({}));
      dataOf(parseFlagsQuery({ account: '12', extra: true })).should.deep.equal({ account: 12 });
      dataOf(parseAllWalletsStatusQuery({
        twoStep: '1',
        silentFailure: '1',
        'copayerA:tokenAddress': ETH_ADDRESS,
        copayerB: { tokenAddress: [ETH_ADDRESS], network: 'mainnet' },
        copayerC: [ETH_ADDRESS]
      }));
    });

    it('should reject repeated or nested values where a single value is read', function() {
      messageOf(parseWalletStatusV2Query({ twoStep: ['1', '1'] })).should.equal('Invalid twoStep');
      messageOf(parseWalletStatusV3Query({ tokenAddress: { a: 'b' } })).should.equal('Invalid tokenAddress');
      messageOf(parseWalletByIdentifierQuery({ walletCheck: ['1'] }, 'wallet')).should.equal('Invalid walletCheck');
      messageOf(parseAllWalletsStatusQuery({ includeExtendedInfo: ['1'] })).should.equal('Invalid includeExtendedInfo');
    });

    it('should leave an empty number format at the wallet default', function() {
      const opts = dataOf(parseWalletStatusV3Query({ numberFormat: '', wallet: 'ignored' }));
      chai.expect(opts.numberFormat).to.equal(undefined);
      opts.should.not.have.property('wallet');
    });

    it('should reject a flags account that is not a number', function() {
      for (const account of ['abc', '-1', '1.5', '', ['1']]) {
        messageOf(parseFlagsQuery({ account })).should.equal('Invalid account');
      }
    });
  });
});

describe('Wallet routes validation', function() {
  type Handler = (req: any, res: any) => unknown;

  function setup() {
    const router = express.Router();
    const error = new ApiErrorHelper().setOpts({ disableLogs: true });
    const returnError = error.returnError.bind(error);
    const server: any = {
      copayerId: 'copayer',
      walletId: 'wallet',
      createWallet: sinon.stub().resolves(),
      addAccess: sinon.stub(),
      joinWallet: sinon.stub(),
      getStatus: sinon.stub(),
      getWalletFromIdentifier: sinon.stub(),
      savePreferences: sinon.stub(),
      getFlags: sinon.stub().resolves({})
    };
    const context = {
      ...createRouteHelpers(returnError),
      returnError,
      getServer: sinon.stub().returns(server),
      getServerWithAuth: sinon.stub().callsFake((...args) => args[args.length - 1](server)),
      getServerWithMultiAuth: sinon.stub().returns([Promise.resolve(server)]),
      createWalletLimiter: sinon.stub().callsArg(2)
    };
    registerWalletRoutes(router, context);
    const response: any = {
      status: sinon.stub().returnsThis(),
      json: sinon.stub().returnsThis(),
      end: sinon.stub().returnsThis()
    };
    return { router, server, response, context };
  }

  function handlerFor(router: express.Router, method: string, path: string): Handler {
    const layer = (router.stack as any[]).find(l => l.route?.path === path && l.route.methods[method]);
    const stack = layer.route.stack;
    return stack[stack.length - 1].handle;
  }

  const requests: Array<[string, string, string, any]> = [
    ['post', '/v2/wallets/', 'createWallet', { body: { name: 'w', m: 1, n: 1, pubKey: 'p', chain: 1 } }],
    ['put', '/v1/copayers/:id/', 'addAccess', { params: { id: 'c' }, body: { requestPubKey: 'k', signature: ['s'] } }],
    ['post', '/v2/wallets/:id/copayers/', 'joinWallet', { params: { id: 'w' }, body: { name: 'me' } }],
    ['get', '/v2/wallets/', 'getStatus', { query: { twoStep: ['1'] } }],
    ['get', '/v3/wallets/', 'getStatus', { query: { network: ['livenet'] } }],
    ['get', '/v1/wallets/all/', 'getStatus', { query: { 'copayer:network': ['livenet'] } }],
    ['get', '/v1/wallets/all/', 'getStatus', { query: { copayer: { multisigContractAddress: [ETH_ADDRESS] } } }],
    ['get', '/v1/wallets/:identifier/', 'getWalletFromIdentifier', { params: { identifier: 'x' }, query: { walletCheck: ['1'] } }],
    ['put', '/v1/preferences', 'savePreferences', { body: { language: 'english' } }],
    ['get', '/v1/flags', 'getFlags', { query: { account: 'abc' } }]
  ];

  for (const [method, path, serviceMethod, req] of requests) {
    it(`should answer ${method.toUpperCase()} ${path} with 400 before ${serviceMethod} for ${JSON.stringify(req)}`, async function() {
      const { router, server, response } = setup();
      await handlerFor(router, method, path)({ query: {}, params: {}, body: {}, headers: {}, ...req }, response);

      response.status.calledOnceWithExactly(400).should.equal(true);
      response.json.calledOnce.should.equal(true);
      response.json.firstCall.args[0].code.should.equal('BADREQUEST');
      server[serviceMethod].called.should.equal(false);
    });
  }

  it('should report a missing pubKey once and stop before creating a server', async function() {
    const { router, server, response, context } = setup();
    const body = { name: 'Test', m: 1, n: 1 };
    await handlerFor(router, 'post', '/v2/wallets/')({ body }, response);

    response.status.calledOnceWithExactly(400).should.equal(true);
    response.json.calledOnceWithExactly({ code: 'BADREQUEST', message: 'Required argument: pubKey missing.' }).should.equal(true);
    context.getServer.called.should.equal(false);
    server.createWallet.called.should.equal(false);
  });

  it('should skip invalid copayer options when silentFailure is enabled', async function() {
    const { router, server, response } = setup();
    const query = { silentFailure: '1', 'copayer:network': ['livenet'] };
    await handlerFor(router, 'get', '/v1/wallets/all/')({ query }, response);

    response.status.called.should.equal(false);
    response.json.calledOnceWithExactly([]).should.equal(true);
    server.getStatus.called.should.equal(false);
  });

  it('should check the route parameter together with the body', async function() {
    const { router, server, response } = setup();
    const body = { requestPubKey: 'k', signature: 's', restrictions: null, extra: true };
    await handlerFor(router, 'put', '/v1/copayers/:id/')({ query: {}, params: { id: 'copayer-id' }, body, headers: {} }, response);

    server.addAccess.calledOnce.should.equal(true);
    server.addAccess.firstCall.args[0].should.deep.equal({ requestPubKey: 'k', signature: 's', copayerId: 'copayer-id' });
    body.should.not.have.property('copayerId');
  });

  it('should pass validated input to the service', async function() {
    const { router, server, response } = setup();
    const body = { name: 'w', m: 1, n: 2, pubKey: 'p', coin: null };
    await handlerFor(router, 'post', '/v2/wallets/')({ query: {}, params: {}, body, headers: {} }, response);

    chai.expect(body.coin).to.equal(null);
    server.createWallet.calledOnce.should.equal(true);
    server.createWallet.firstCall.args[0].should.deep.equal({ name: 'w', m: 1, n: 2, pubKey: 'p' });
  });

  it('should apply the route wallet id and drop nulls without changing the join request', async function() {
    const { router, server, response } = setup();
    const fields = { name: 'me', xPubKey: 'xpub', requestPubKey: 'key', copayerSignature: 'sig' };
    const body = { ...fields, walletId: 'body-id', chain: null, extra: true };
    await handlerFor(router, 'post', '/v2/wallets/:id/copayers/')({ params: { id: 'route-id' }, body }, response);

    server.joinWallet.firstCall.args[0].should.deep.equal({ ...fields, walletId: 'route-id' });
    body.should.deep.equal({ ...fields, walletId: 'body-id', chain: null, extra: true });
  });

  it('should preserve nullable preferences', async function() {
    const { router, server, response } = setup();
    const body = { language: null, tokenAddresses: null };
    await handlerFor(router, 'put', '/v1/preferences')({ body }, response);

    server.savePreferences.firstCall.args[0].should.deep.equal(body);
  });

  it('should convert query flags to service options', async function() {
    const { router, server, response } = setup();
    const query = { includeExtendedInfo: '1', twoStep: '0', serverMessageArray: '1', numberFormat: 'hex' };
    await handlerFor(router, 'get', '/v3/wallets/')({ query }, response);

    server.getStatus.firstCall.args[0].should.include({
      includeExtendedInfo: true, twoStep: false, includeServerMessages: true, numberFormat: 'hex'
    });
  });

  it('should use both per-copayer query formats without changing the token list', async function() {
    const { router, server, response } = setup();
    server.getStatus.callsArgWith(1, null, {});
    const query = { 'copayer:network': 'mainnet', copayer: { tokenAddress: [ETH_ADDRESS] } };
    await handlerFor(router, 'get', '/v1/wallets/all/')({ query }, response);

    server.getStatus.calledTwice.should.equal(true);
    server.getStatus.firstCall.args[0].should.include({ network: 'mainnet', tokenAddress: null });
    server.getStatus.secondCall.args[0].should.include({ network: 'mainnet', tokenAddress: ETH_ADDRESS });
    query.copayer.tokenAddress.should.deep.equal([ETH_ADDRESS]);
  });
});
