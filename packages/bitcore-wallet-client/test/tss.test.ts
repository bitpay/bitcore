'use strict';

import sinon from 'sinon';
import * as chai from 'chai';
import BWS from '@bitpay-labs/bitcore-wallet-service';
import { Defaults as BwsDefaults } from '@bitpay-labs/bitcore-wallet-service/ts_build/src/lib/common/defaults';
import {
  TssKeyGen as BwsTssKeyGen,
  TssSign as BwsTssSign
} from '@bitpay-labs/bitcore-wallet-service/ts_build/src/lib/tss';
import request from 'supertest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import util from 'util';
import { ECIES } from '@bitpay-labs/bitcore-tss';
import { Request } from '../src/lib/request';
import { BitcoreLib, Deriver } from '@bitpay-labs/crypto-wallet-core';
import {
  TssKeyGen,
  TssKey,
  createWallet as createTssWallet,
  joinWallet as joinTssWallet
} from '../src/lib/tsskey';
import { TssSign } from '../src/lib/tsssign';
import log from '../src/lib/log';
import Client, { Credentials, type Network, Utils } from '../src';
import {
  helpers,
  blockchainExplorerMock
} from './helpers';
import type { IErrorSpec } from '../src/lib/errors/spec';

const should = chai.should();
const datadir = path.join(__dirname, 'data');
const Key = Client.Key;

describe('TSS', function() {
  this.timeout(Math.max(this['_timeout'], 10000));

  const happyPath = testName => `\u263A HAPPY PATH - ${testName}`;

  let db;
  let storage;
  let dbConnection;
  let app;
  const sandbox = sinon.createSandbox();
  const chain = 'ETH';
  const network = 'livenet';
  const m = 2;
  const n = 3;
  const derivationPath = Deriver.pathFor(chain, network);

  before(function(done) {
    helpers.newDb(null, (err, database, connection) => {
      dbConnection = connection;
      db = database;
      storage = new BWS.Storage({ db });
      BWS.Storage.createIndexes(db);

      const expressApp = new BWS.ExpressApp();
      expressApp.start(
        {
          ignoreRateLimiter: true,
          storage: storage,
          blockchainExplorer: blockchainExplorerMock,
          disableLogs: true,
          doNotCheckV8: true
        },
        () => {
          app = expressApp.app;

          if (!process.env.BWC_SHOW_LOGS) {
            sandbox.stub(log, 'warn');
            sandbox.stub(log, 'info');
            sandbox.stub(log, 'error');
          }
          done();
        }
      );
    });
  });

  beforeEach(function() {
    sandbox.stub(BwsTssKeyGen, 'getMessagesForParty').callsFake(async function(params) {
      params.maxWaitTimeSec = 1;
      return (BwsTssKeyGen.getMessagesForParty as any).wrappedMethod.call(this, params);
    });
    sandbox.stub(BwsTssSign, 'getMessagesForParty').callsFake(async function(params) {
      params.maxWaitTimeSec = 1;
      return (BwsTssSign.getMessagesForParty as any).wrappedMethod.call(this, params);
    });
  });

  after(function(done) {
    dbConnection.close(done);
  });

  afterEach(function() {
    sandbox.restore();
  });

  describe('Key Generation', function() {
    const party0Key = new Key({ seedType: 'new' });
    const party1Key = new Key({ seedType: 'new' });
    const party2Key = new Key({ seedType: 'new' });
    let tss0: TssKeyGen;
    let tss1: TssKeyGen;
    let tss2: TssKeyGen;
    let joinCode1: string;
    let joinCode2: string;

    afterEach(function() {
      tss0?.unsubscribe();
      tss1?.unsubscribe();
      tss2?.unsubscribe();
    });

    it(happyPath('should instantiate a new TssKeyGen class'), function() {
      tss0 = new TssKeyGen({
        chain,
        network,
        baseUrl: '/bws/api',
        request: request(app),
        key: party0Key
      });
      should.exist(tss0);
      tss0.should.be.instanceOf(TssKeyGen);
    });

    it(happyPath('should start a new keygen session'), async function() {
      const result = await tss0.newKey({ m, n });
      should.exist(result);
      result.should.equal(tss0);
      tss0.id.should.be.a('string');
      const chainXpriv = BitcoreLib.HDPrivateKey.fromString(party0Key.get().xPrivKey).deriveChild(derivationPath);
      const seed = crypto.createHash('sha256').update(chainXpriv.toBuffer()).digest();
      tss0.id.should.equal(crypto.createHash('sha256').update(crypto.createHash('sha256').update(seed).digest()).digest('hex'));
      tss0.m.should.equal(m);
      tss0.n.should.equal(n);
      tss0.partyId.should.equal(0);
    });

    it(happyPath('should create a join code'), async function() {
      const code1 = await tss0.createJoinCode({
        partyId: 1,
        partyPubKey: party1Key.createCredentials(null, { network, n: 1, account: 0 }).requestPubKey
      });
      should.exist(code1);
      code1.should.be.a('string');
      BitcoreLib.util.js.isHexaString(code1).should.equal(true);
      joinCode1 = code1;

      const code2 = await tss0.createJoinCode({
        partyId: 2,
        partyPubKey: party2Key.createCredentials(null, { network, n: 1, account: 0 }).requestPubKey
      });
      should.exist(code2);
      code2.should.be.a('string');
      BitcoreLib.util.js.isHexaString(code2).should.equal(true);
      joinCode2 = code2;
    });

    it('should not produce a deterministic join code', async function() {
      const code = await tss0.createJoinCode({
        partyId: 1,
        partyPubKey: party1Key.createCredentials(null, { network, n: 1, account: 0 }).requestPubKey
      });
      should.exist(code);
      code.should.be.a('string');
      BitcoreLib.util.js.isHexaString(code).should.equal(true);
      code.should.not.equal(joinCode1);
    });

    it('should encode the join code per the encoding option', async function() {
      const code = await tss0.createJoinCode({
        partyId: 1,
        partyPubKey: party1Key.createCredentials(null, { network, n: 1, account: 0 }).requestPubKey,
        opts: { encoding: 'base64' }
      });
      should.exist(code);
      code.should.be.a('string');
      code.should.not.equal(joinCode1);
      BitcoreLib.util.js.isHexaString(code).should.equal(false);
    });

    it('should not allow other party to use join code', async function() {
      try {
        const tss = new TssKeyGen({
          chain,
          network,
          baseUrl: '/bws/api',
          request: request(app),
          key: party0Key
        });
        // party0 should not be able to use party1's join code
        const result = await tss.joinKey({ code: joinCode1 });
        throw new Error('Should not have been able to join');
      } catch (err) {
        err.message.should.equal('Invalid checksum');
      }

      try {
        const tss = new TssKeyGen({
          chain,
          network,
          baseUrl: '/bws/api',
          request: request(app),
          key: party2Key
        });
        // party2 should not be able to use party1's join code
        const result = await tss.joinKey({ code: joinCode1 });
        throw new Error('Should not have been able to join');
      } catch (err) {
        err.message.should.equal('Invalid checksum');
      }
    });

    it(happyPath('should use the join code to join a keygen session'), async function() {
      // party 1
      tss1 = new TssKeyGen({
        chain,
        network,
        baseUrl: '/bws/api',
        request: request(app),
        key: party1Key
      });
      let result = await tss1.joinKey({ code: joinCode1 });
      should.exist(result);
      result.should.equal(tss1);
      tss1.id.should.equal(tss0.id);
      tss1.m.should.equal(m);
      tss1.n.should.equal(n);
      tss1.partyId.should.equal(1);

      // party 2
      tss2 = new TssKeyGen({
        chain,
        network,
        baseUrl: '/bws/api',
        request: request(app),
        key: party2Key
      });
      result = await tss2.joinKey({ code: joinCode2 });
      should.exist(result);
      result.should.equal(tss2);
      tss2.id.should.equal(tss0.id);
      tss2.m.should.equal(m);
      tss2.n.should.equal(n);
      tss2.partyId.should.equal(2);
    });

    it(happyPath('should start round 1 by party1'), async function() {
      const e0 = tss0.exportSession();
      const e1 = tss1.exportSession();
      const e2 = tss2.exportSession();
      const sesh = await storage.fetchTssKeyGenSession({ id: tss0.id });

      // I chose to start the round with party 1. In practice, anyone can start the round
      const response = new Promise(r => tss1.once('roundsubmitted', r));
      tss1.on('error', (e) => { should.not.exist(e?.message ?? e); });
      tss1.subscribe({ timeout: 10, iterHandler: () => tss1.unsubscribe() });
      const submittedRound = await response;
      submittedRound.should.equal(1);
    });

    it('should not allow party1 to go on to the next round', function(done) {
      const doReqSpy = sandbox.spy(Request.prototype, 'doRequest');
      tss1.on('error', (e) => { should.not.exist(e?.message ?? e); });
      tss1.subscribe({ timeout: 10, iterHandler: () => {
        tss1.unsubscribe();
        doReqSpy.callCount.should.equal(1);
        doReqSpy.args[0][0].should.equal('get');
        doReqSpy.args[0][1].should.include(`/v1/tss/keygen/${tss1.id}/1?r=`);
        done();
      } });
    });

    it(happyPath('should continue round 1'), async function() {
      const response0 = new Promise(r => tss0.once('roundsubmitted', r));
      const response2 = new Promise(r => tss2.once('roundsubmitted', r));
      tss0.on('error', (e) => { should.not.exist(e?.message ?? e); });
      tss2.on('error', (e) => { should.not.exist(e?.message ?? e); });
      tss0.subscribe({ timeout: 10, iterHandler: () => tss0.unsubscribe() });
      tss2.subscribe({ timeout: 10, iterHandler: () => tss2.unsubscribe() });
      const submitted0Round = await response0;
      const submitted2Round = await response2;
      submitted0Round.should.equal(1);
      submitted2Round.should.equal(1);
    });

    it('should export and restore the session', async function() {
      const s0 = tss0.exportSession();
      const s1 = tss1.exportSession();
      const s2 = tss2.exportSession();
      should.exist(s0);
      should.exist(s1);
      should.exist(s2);
      s0.should.be.a('string');
      s1.should.be.a('string');
      s2.should.be.a('string');

      tss0 = await new TssKeyGen({
        chain,
        network,
        baseUrl: '/bws/api',
        request: request(app),
        key: party0Key
      }).restoreSession({ session: s0 });

      tss1 = await new TssKeyGen({
        chain,
        network,
        baseUrl: '/bws/api',
        request: request(app),
        key: party1Key
      }).restoreSession({ session: s1 });
      
      tss2 = await new TssKeyGen({
        chain,
        network,
        baseUrl: '/bws/api',
        request: request(app),
        key: party2Key
      }).restoreSession({ session: s2 });
    });

    it(happyPath('should do round 2 (with API fault tolerance)'), async function() {
      // fault tolerance setup
      const postStub = sandbox.stub(Request.prototype, 'post').throws(new Error('restore me'));
      const t0RestoreSessionSpy = sandbox.spy(tss0, 'restoreSession');
      const t1RestoreSessionSpy = sandbox.spy(tss1, 'restoreSession');
      const t2RestoreSessionSpy = sandbox.spy(tss2, 'restoreSession');
      function restore() { postStub.restore?.(); };

      const response0 = new Promise(r => tss0.once('roundsubmitted', r));
      const response1 = new Promise(r => tss1.once('roundsubmitted', r));
      const response2 = new Promise(r => tss2.once('roundsubmitted', r));
      tss0.on('error', (e) => { e.message === 'restore me' ? restore() : should.not.exist(e?.message ?? e); });
      tss1.on('error', (e) => { e.message === 'restore me' ? restore() : should.not.exist(e?.message ?? e); });
      tss2.on('error', (e) => { e.message === 'restore me' ? restore() : should.not.exist(e?.message ?? e); });
      tss0.subscribe({ timeout: 10, iterHandler: () => tss0.unsubscribe() });
      tss1.subscribe({ timeout: 10, iterHandler: () => tss1.unsubscribe() });
      tss2.subscribe({ timeout: 10, iterHandler: () => tss2.unsubscribe() });
      const submitted0Round = await response0;
      submitted0Round.should.equal(2);
      const submitted1Round = await response1;
      submitted1Round.should.equal(2);
      const submitted2Round = await response2;
      submitted2Round.should.equal(2);
      // check that the fault tolerance worked
      (t0RestoreSessionSpy.callCount + t1RestoreSessionSpy.callCount + t2RestoreSessionSpy.callCount).should.be.gte(1);
    });

    it(happyPath('should do round 3'), async function() {
      const response0 = new Promise(r => tss0.once('roundsubmitted', r));
      const response1 = new Promise(r => tss1.once('roundsubmitted', r));
      const response2 = new Promise(r => tss2.once('roundsubmitted', r));
      tss0.on('error', (e) => { should.not.exist(e?.message ?? e); });
      tss1.on('error', (e) => { should.not.exist(e?.message ?? e); });
      tss2.on('error', (e) => { should.not.exist(e?.message ?? e); });
      tss0.subscribe({ timeout: 10, iterHandler: () => tss0.unsubscribe() });
      tss1.subscribe({ timeout: 10, iterHandler: () => tss1.unsubscribe() });
      tss2.subscribe({ timeout: 10, iterHandler: () => tss2.unsubscribe() });
      const submitted0Round = await response0;
      submitted0Round.should.equal(3);
      const submitted1Round = await response1;
      submitted1Round.should.equal(3);
      const submitted2Round = await response2;
      submitted2Round.should.equal(3);
    });

    it(happyPath('should do round 4'), async function() {
      // round 4 does not emit a roundsubmitted event b/c the keychain is ready
      const response0 = new Promise(r => tss0.once('roundprocessed', r));
      const response1 = new Promise(r => tss1.once('roundprocessed', r));
      const response2 = new Promise(r => tss2.once('roundprocessed', r));
      const complete = new Promise(r => tss0.once('complete', r));
      tss0.on('error', (e) => { should.not.exist(e?.message ?? e); });
      tss1.on('error', (e) => { should.not.exist(e?.message ?? e); });
      tss2.on('error', (e) => { should.not.exist(e?.message ?? e); });
      tss0.subscribe({ timeout: 10, iterHandler: () => tss0.unsubscribe() });
      tss1.subscribe({ timeout: 10, iterHandler: () => tss1.unsubscribe() });
      tss2.subscribe({ timeout: 10, iterHandler: () => tss2.unsubscribe() });
      const processed0Round = await response0;
      processed0Round.should.equal(4);
      const processed1Round = await response1;
      processed1Round.should.equal(4);
      const processed2Round = await response2;
      processed2Round.should.equal(4);
      // ensure that the rounds are completed so-as to prevent a race condition with the following test(s)
      await complete;
    });

    it(happyPath('should have stored the shared pub key'), async function() {
      const session = await storage.fetchTssKeyGenSession({ id: tss0.id });
      should.exist(session.sharedPublicKey);

      const key = tss0.getTssKey();
      should.exist(key);
      key.keychain.commonKeyChain.should.equal(session.sharedPublicKey);
    });

    it(happyPath('should have not stored the encrypted key shares'), async function() {
      const session = await storage.fetchTssKeyGenSession({ id: tss0.id });
      session.keyShares.length.should.equal(n);
      session.keyShares.every(share => share == null).should.equal(true); // encrypted keyshares are not stored
      return;

      // If we every decide to store the encrypted key shares...
      const key0 = tss0.getTssKey();
      const hdKey0 = new BitcoreLib.HDPrivateKey(party0Key.get().xPrivKey).deriveChild(derivationPath);
      const expected0 = key0.keychain.privateKeyShare.toString('base64') + ':' + key0.keychain.reducedPrivateKeyShare.toString('base64');
      ECIES.decrypt({
        payload: Buffer.from(session.keyShares[0], 'base64'),
        privateKey: hdKey0.privateKey,
        publicKey: hdKey0.publicKey
      }).toString().should.equal(expected0);
      const key1 = tss1.getTssKey();
      const hdKey1 = new BitcoreLib.HDPrivateKey(party1Key.get().xPrivKey).deriveChild(derivationPath);
      const expected1 = key1.keychain.privateKeyShare.toString('base64') + ':' + key1.keychain.reducedPrivateKeyShare.toString('base64');
      ECIES.decrypt({
        payload: Buffer.from(session.keyShares[1], 'base64'),
        privateKey: hdKey1.privateKey,
        publicKey: hdKey1.publicKey
      }).toString().should.equal(expected1);
      const key2 = tss2.getTssKey();
      const hdKey2 = new BitcoreLib.HDPrivateKey(party2Key.get().xPrivKey).deriveChild(derivationPath);
      const expected2 = key2.keychain.privateKeyShare.toString('base64') + ':' + key2.keychain.reducedPrivateKeyShare.toString('base64');
      ECIES.decrypt({
        payload: Buffer.from(session.keyShares[2], 'base64'),
        privateKey: hdKey2.privateKey,
        publicKey: hdKey2.publicKey
      }).toString().should.equal(expected2);
    });

    it('should not export a completed session', function() {
      should.throw(() => { tss0.exportSession(); }, /Cannot export a completed session/);
    });

    it('should cleanly handle a subscription to a finished session', async function() {
      const tss0EmitSpy = sandbox.spy(tss0, 'emit');
      const complete = new Promise(r => tss0.once('complete', r));
      tss0.on('error', (e) => { should.not.exist(e?.message ?? e); });
      tss0.subscribe({ timeout: 10, iterHandler: () => tss0.unsubscribe() });
      await complete;
      tss0EmitSpy.args.filter(o => o[0] === 'roundready').length.should.equal(0);
      tss0EmitSpy.args.filter(o => o[0] === 'tsskey').length.should.equal(1);
      tss0EmitSpy.args.filter(o => o[0] === 'complete').length.should.equal(1);
    });

    // Keeping for documentation purposes
    it.skip('SKIP ME - save to data dir', function() { 
      fs.writeFileSync(`${datadir}/tss-party0.json`, JSON.stringify({ key: party0Key.toObj(), tss: tss0.getTssKey().toObj() }, null, 2));
      fs.writeFileSync(`${datadir}/tss-party1.json`, JSON.stringify({ key: party1Key.toObj(), tss: tss1.getTssKey().toObj() }, null, 2));
      fs.writeFileSync(`${datadir}/tss-party2.json`, JSON.stringify({ key: party2Key.toObj(), tss: tss2.getTssKey().toObj() }, null, 2));
    });

    describe('With Password', function() {
      const password = 'super|secret:password';

      async function setupSession(password) {
        const party0Key = new Key({ seedType: 'new' });
        const party1Key = new Key({ seedType: 'new' });
        const party2Key = new Key({ seedType: 'new' });
        const tss0 = new TssKeyGen({
          chain,
          network,
          baseUrl: '/bws/api',
          request: request(app),
          key: party0Key
        });
        const tss1 = new TssKeyGen({
          chain,
          network,
          baseUrl: '/bws/api',
          request: request(app),
          key: party1Key
        });
        const tss2 = new TssKeyGen({
          chain,
          network,
          baseUrl: '/bws/api',
          request: request(app),
          key: party2Key
        });
        await tss0.newKey({ m, n, password });
        return { tss0, tss1, tss2, party0Key, party1Key, party2Key };
      };

      it(happyPath('should start a new keygen session with a password'), async function() {
        const party0Key = new Key({ seedType: 'new' });
        const tss0 = new TssKeyGen({
          chain,
          network,
          baseUrl: '/bws/api',
          request: request(app),
          key: party0Key
        });
        const result = await tss0.newKey({ m, n, password });
        should.exist(result);
        result.should.equal(tss0);
        tss0.id.should.be.a('string');
        const chainXpriv = BitcoreLib.HDPrivateKey.fromString(party0Key.get().xPrivKey).deriveChild(derivationPath);
        const seed = crypto.createHash('sha256').update(chainXpriv.toBuffer()).digest();
        tss0.id.should.equal(crypto.createHash('sha256').update(crypto.createHash('sha256').update(seed).digest()).digest('hex'));
        tss0.m.should.equal(m);
        tss0.n.should.equal(n);
        tss0.partyId.should.equal(0);
        const session = await storage.fetchTssKeyGenSession({ id: tss0.id });
        should.exist(session.joinPassword);
      });

      it(happyPath('should join key with a password'), async function() {
        const { tss0, tss1, tss2, ...keys } = await setupSession(password);
        const code1 = await tss0.createJoinCode({
          partyId: 1,
          partyPubKey: keys.party1Key.createCredentials(null, { network, n: 1, account: 0 }).requestPubKey
        });
        should.exist(code1);
        await tss1.joinKey({ code: code1, password });
        const session = await storage.fetchTssKeyGenSession({ id: tss1.id });
        session.participants.should.deep.equal([
          keys.party0Key.createCredentials(null, { chain, network, n: 1, account: 0 }).copayerId,
          keys.party1Key.createCredentials(null, { chain, network, n: 1, account: 0 }).copayerId,
          null
        ]);
      });

      it(happyPath('should join key with a password embedded in the join code'), async function() {
        const { tss0, tss1, tss2, ...keys } = await setupSession(password);
        const code1 = await tss0.createJoinCode({
          partyId: 1,
          partyPubKey: keys.party1Key.createCredentials(null, { chain, network, n: 1, account: 0 }).requestPubKey,
          extra: password
        });
        should.exist(code1);
        await tss1.joinKey({ code: code1 });
        const session = await storage.fetchTssKeyGenSession({ id: tss1.id });
        session.participants.should.deep.equal([
          keys.party0Key.createCredentials(null, { chain, network, n: 1, account: 0 }).copayerId,
          keys.party1Key.createCredentials(null, { chain, network, n: 1, account: 0 }).copayerId,
          null
        ]);
      });

      it('should NOT join key with a WRONG password', async function() {
        const { tss0, tss1, tss2, ...keys } = await setupSession(password);
        const code1 = await tss0.createJoinCode({
          partyId: 1,
          partyPubKey: keys.party1Key.createCredentials(null, { chain, network, n: 1, account: 0 }).requestPubKey
        });
        should.exist(code1);
        try {
          await tss1.joinKey({ code: code1, password: 'wrongpassword' });
          throw new Error('should have thrown');
        } catch (err) {
          err.message.should.include('TSS_INVALID_PASSWORD');
        }
        const session = await storage.fetchTssKeyGenSession({ id: tss1.id });
        session.participants.should.deep.equal([
          keys.party0Key.createCredentials(null, { chain, network, n: 1, account: 0 }).copayerId,
          null, // not joined
          null
        ]);
      });

      it('should NOT join key with a MISSING password', async function() {
        const { tss0, tss1, tss2, ...keys } = await setupSession(password);
        const code1 = await tss0.createJoinCode({
          partyId: 1,
          partyPubKey: keys.party1Key.createCredentials(null, { chain, network, n: 1, account: 0 }).requestPubKey
        });
        should.exist(code1);
        try {
          await tss1.joinKey({ code: code1 });
          throw new Error('should have thrown');
        } catch (err) {
          err.message.should.include('TSS_INVALID_PASSWORD');
        }
        const session = await storage.fetchTssKeyGenSession({ id: tss1.id });
        session.participants.should.deep.equal([
          keys.party0Key.createCredentials(null, { chain, network, n: 1, account: 0 }).copayerId,
          null, // not joined
          null
        ]);
      });
    });

    describe('Out of partyId order', function() {
      let tss0: TssKeyGen;
      let tss1: TssKeyGen;
      let tss2: TssKeyGen;

      afterEach(function() {
        tss0?.unsubscribe();
        tss1?.unsubscribe();
        tss2?.unsubscribe();
      });

      it(happyPath('should generate the key when parties join out of partyId order'), async function() {
        const party0Key = new Key({ seedType: 'new' });
        const party1Key = new Key({ seedType: 'new' });
        const party2Key = new Key({ seedType: 'new' });
        tss0 = new TssKeyGen({
          chain,
          network,
          baseUrl: '/bws/api',
          request: request(app),
          key: party0Key
        });
        tss1 = new TssKeyGen({
          chain,
          network,
          baseUrl: '/bws/api',
          request: request(app),
          key: party1Key
        });
        tss2 = new TssKeyGen({
          chain,
          network,
          baseUrl: '/bws/api',
          request: request(app),
          key: party2Key
        });
        await tss0.newKey({ m, n });
        const code1 = await tss0.createJoinCode({
          partyId: 1,
          partyPubKey: party1Key.createCredentials(null, { network, n: 1, account: 0 }).requestPubKey
        });
        const code2 = await tss0.createJoinCode({
          partyId: 2,
          partyPubKey: party2Key.createCredentials(null, { network, n: 1, account: 0 }).requestPubKey
        });

        await tss2.joinKey({ code: code2 });
        await tss1.joinKey({ code: code1 });
        let session = await storage.fetchTssKeyGenSession({ id: tss0.id });
        session.rounds[0].map(message => message.fromPartyId).should.deep.equal([0, 2, 1]);

        const complete0 = new Promise(r => tss0.once('complete', r));
        const complete1 = new Promise(r => tss1.once('complete', r));
        const complete2 = new Promise(r => tss2.once('complete', r));
        tss0.on('error', (e) => { should.not.exist(e?.message ?? e); });
        tss1.on('error', (e) => { should.not.exist(e?.message ?? e); });
        tss2.on('error', (e) => { should.not.exist(e?.message ?? e); });
        tss0.subscribe({ timeout: 10 });
        tss1.subscribe({ timeout: 10 });
        tss2.subscribe({ timeout: 10 });
        await Promise.all([complete0, complete1, complete2]);

        session = await storage.fetchTssKeyGenSession({ id: tss0.id });
        tss0.getTssKey().keychain.commonKeyChain.should.equal(session.sharedPublicKey);
        tss1.getTssKey().keychain.commonKeyChain.should.equal(session.sharedPublicKey);
        tss2.getTssKey().keychain.commonKeyChain.should.equal(session.sharedPublicKey);
      });
    });
  });

  describe('Wallets', function() {
    const walletChain = chain.toLowerCase();
    const walletName = 'TSS wallet';
    const copayerNames = ['party0', 'party1', 'party2'];
    const partyKeys = [new Key({ seedType: 'new' }), new Key({ seedType: 'new' }), new Key({ seedType: 'new' })];
    let keygens: TssKeyGen[];
    let tssKeys: TssKey[];
    let baseWallet;
    /** Each party's credentials for the base (ETH) wallet */
    let baseCredentials: Credentials[];
    /** Each party's credentials for the sibling ARB wallet */
    let arbCredentials: Credentials[];

    const tssWalletParams = (partyId: number, credentials: Credentials[] = baseCredentials) => ({
      baseKey: tssKeys[partyId],
      baseCredentials: credentials[partyId],
      baseUrl: '/bws/api',
      request: request(app),
      copayerName: copayerNames[partyId]
    });
    const createSibling = (opts: { chain: string; network?: Network }, credentials?: Credentials[]) =>
      createTssWallet({ ...tssWalletParams(0, credentials), walletName: `${walletName} ${opts.chain}`, opts });
    const joinSibling = (partyId: number, opts: { chain: string; network?: Network }, credentials?: Credentials[]) =>
      joinTssWallet({ ...tssWalletParams(partyId, credentials), opts });

    const getClient = (credentials: Credentials) => {
      const client = new Client({ baseUrl: '/bws/api', request: request(app) });
      client.fromObj(credentials.toObj());
      return client;
    };
    const expectRejection = async (promise: Promise<unknown>, regex: RegExp) => {
      const err = await promise.then(() => null, e => e);
      should.exist(err, 'Expected the promise to reject');
      err.message.should.match(regex);
    };
    const fetchWallet = (walletId: string) => util.promisify(storage.fetchWallet).call(storage, walletId);
    const countWallets = () => db.collection(BWS.Storage.collections.WALLETS).countDocuments();

    afterEach(function() {
      for (const keygen of keygens || []) {
        keygen.unsubscribe();
      }
    });

    it(happyPath('should create and join the wallet when the key is generated'), async function() {
      keygens = partyKeys.map(key => new TssKeyGen({
        chain,
        network,
        baseUrl: '/bws/api',
        request: request(app),
        key
      }));
      await keygens[0].newKey({ m, n });
      for (const partyId of [1, 2]) {
        const code = await keygens[0].createJoinCode({ partyId, partyPubKey: keygens[partyId].getAuthPublicKey() });
        await keygens[partyId].joinKey({ code });
      }

      const wallets = keygens.map(keygen => new Promise<any>((resolve, reject) => {
        keygen.once('wallet', resolve);
        keygen.on('error', reject);
      }));
      keygens[0].subscribe({ timeout: 10, walletName, copayerName: copayerNames[0] });
      keygens[1].subscribe({ timeout: 10, copayerName: copayerNames[1] });
      keygens[2].subscribe({ timeout: 10, copayerName: copayerNames[2] });
      const [wallet0, wallet1, wallet2] = await Promise.all(wallets);

      wallet0.id.should.equal(wallet1.id);
      wallet0.id.should.equal(wallet2.id);
      wallet0.chain.should.equal(walletChain);
      wallet0.tssKeyId.should.equal(keygens[0].id);
      baseWallet = await fetchWallet(wallet0.id);
      baseWallet.copayers.length.should.equal(n);

      tssKeys = keygens.map(keygen => keygen.getTssKey());
      for (const key of tssKeys) {
        key.metadata.keygenChain.should.equal(walletChain);
      }

      // Load the base wallet credentials like a wallet app would
      baseCredentials = [];
      for (const key of tssKeys) {
        const client = getClient(key.createCredentials(null, { chain: walletChain, network, account: 0 }));
        await client.openWallet();
        client.credentials.walletId.should.equal(baseWallet.id);
        client.credentials.publicKeyRing.length.should.equal(n);
        baseCredentials.push(client.credentials);
      }
    });

    it('should error if a party joins a sibling wallet before the leader creates it', async function() {
      await expectRejection(joinSibling(1, { chain: 'arb' }), /TSS_BWS_JOIN_SECRET_NOT_FOUND/);
    });

    it('should not let a party other than the leader create a sibling wallet', async function() {
      const walletCount = await countWallets();
      await expectRejection(
        createTssWallet({ ...tssWalletParams(1), walletName, opts: { chain: 'arb' } }),
        /Only the TSS key session leader can create the wallet/
      );
      (await countWallets()).should.equal(walletCount);
    });

    it('should not create a sibling wallet if the leader is missing public keys of other parties', async function() {
      const walletCount = await countWallets();
      const credentials = Credentials.fromObj({ ...baseCredentials[0].toObj(), publicKeyRing: baseCredentials[0].publicKeyRing.slice(0, 2) });
      await expectRejection(createSibling({ chain: 'arb' }, [credentials]), /Missing the public keys of some TSS parties/);
      (await countWallets()).should.equal(walletCount);
    });

    it(happyPath('should create a sibling wallet on another chain'), async function() {
      const { wallet, credentials } = await createSibling({ chain: 'arb' });
      wallet.id.should.not.equal(baseWallet.id);
      wallet.chain.should.equal('arb');
      wallet.tssKeyId.should.equal(baseWallet.tssKeyId);
      wallet.clientDerivedPublicKey.should.equal(baseWallet.clientDerivedPublicKey);

      credentials.walletId.should.equal(wallet.id);
      credentials.walletName.should.equal(`${walletName} arb`);
      credentials.chain.should.equal('arb');
      credentials.coin.should.equal('arb');
      credentials.tssKeyId.should.equal(baseWallet.tssKeyId);
      credentials.copayerId.should.equal(Utils.xPubToCopayerId('arb', baseCredentials[0].xPubKey));
      credentials.clientDerivedPublicKey.should.equal(baseCredentials[0].clientDerivedPublicKey);
      credentials.walletPrivKey.should.not.equal(baseCredentials[0].walletPrivKey);
      credentials.sharedEncryptingKey.should.not.equal(baseCredentials[0].sharedEncryptingKey);
      arbCredentials = [credentials];
    });

    it(happyPath('should join a sibling wallet on another chain'), async function() {
      for (const partyId of [1, 2]) {
        const { wallet, credentials } = await joinSibling(partyId, { chain: 'arb' });
        wallet.id.should.equal(arbCredentials[0].walletId);
        credentials.walletId.should.equal(wallet.id);
        credentials.walletName.should.equal(`${walletName} arb`);
        credentials.chain.should.equal('arb');
        credentials.tssKeyId.should.equal(baseWallet.tssKeyId);
        credentials.copayerId.should.equal(Utils.xPubToCopayerId('arb', baseCredentials[partyId].xPubKey));
        credentials.walletPrivKey.should.equal(arbCredentials[0].walletPrivKey);
        credentials.sharedEncryptingKey.should.equal(arbCredentials[0].sharedEncryptingKey);
        arbCredentials.push(credentials);
      }
      (await fetchWallet(arbCredentials[0].walletId)).copayers.length.should.equal(n);
    });

    it('should open the sibling wallet with its credentials', async function() {
      for (const [partyId, credentials] of arbCredentials.entries()) {
        const client = getClient(credentials);
        await client.openWallet();
        const { wallet } = await client.getStatus();
        wallet.name.should.equal(`${walletName} arb`); // decrypted with the sibling wallet's shared encrypting key
        wallet.copayers.map(c => c.name).sort().should.deep.equal(copayerNames);
        client.credentials.isComplete().should.equal(true);
        client.credentials.publicKeyRing.length.should.equal(n);
        arbCredentials[partyId] = client.credentials;
      }
    });

    it('should derive the same address as the base wallet', async function() {
      const baseAddress = await getClient(baseCredentials[0]).createAddress();
      const arbAddress = await getClient(arbCredentials[0]).createAddress();
      arbAddress.address.should.equal(baseAddress.address);
    });

    it('should return the existing sibling wallet when creating or joining it again', async function() {
      const { wallet, credentials } = await createSibling({ chain: 'arb' });
      wallet.id.should.equal(arbCredentials[0].walletId);
      credentials.walletPrivKey.should.equal(arbCredentials[0].walletPrivKey);
      credentials.walletName.should.equal(`${walletName} arb`);

      for (const partyId of [1, 2]) {
        const { wallet, credentials } = await joinSibling(partyId, { chain: 'arb' });
        wallet.id.should.equal(arbCredentials[0].walletId);
        credentials.walletPrivKey.should.equal(arbCredentials[0].walletPrivKey);
      }
      (await fetchWallet(arbCredentials[0].walletId)).copayers.length.should.equal(n);
    });

    it('should let the parties join if the leader retries after failing to store the join secrets', async function() {
      sandbox.stub(BwsTssKeyGen, 'storeBwsJoinSecrets').rejects(new Error('db unavailable'));
      await expectRejection(createSibling({ chain: 'op' }), /./);
      sandbox.restore();
      await expectRejection(joinSibling(1, { chain: 'op' }), /TSS_BWS_JOIN_SECRET_NOT_FOUND/);

      const { wallet } = await createSibling({ chain: 'op' });
      for (const partyId of [1, 2]) {
        (await joinSibling(partyId, { chain: 'op' })).wallet.id.should.equal(wallet.id);
      }
      (await fetchWallet(wallet.id)).copayers.length.should.equal(n);
    });

    it('should create and join a sibling wallet from another sibling wallet', async function() {
      const { wallet } = await createSibling({ chain: 'base' }, arbCredentials);
      wallet.chain.should.equal('base');
      for (const partyId of [1, 2]) {
        (await joinSibling(partyId, { chain: 'base' }, arbCredentials)).wallet.id.should.equal(wallet.id);
      }
      (await fetchWallet(wallet.id)).copayers.length.should.equal(n);
    });

    it('should use the base wallet chain for keys generated before keygenChain was stored', async function() {
      const legacyKeys = tssKeys.map(key => {
        const obj = key.toObj();
        delete obj.metadata.keygenChain;
        return new TssKey(obj);
      });
      const params = (partyId: number, credentials?: Credentials[]) => ({ ...tssWalletParams(partyId, credentials), baseKey: legacyKeys[partyId] });
      const { wallet, credentials } = await createTssWallet({ ...params(0), walletName, opts: { chain: 'matic' } });
      const maticCredentials = [credentials];
      for (const partyId of [1, 2]) {
        const { wallet: joined, credentials } = await joinTssWallet({ ...params(partyId), opts: { chain: 'matic' } });
        joined.id.should.equal(wallet.id);
        maticCredentials.push(credentials);
      }

      // The keygen chain is stored on the key so that it isn't lost when the key is saved with the sibling wallet
      for (const key of legacyKeys) {
        key.metadata.keygenChain.should.equal(walletChain);
        key.toObj().metadata.keygenChain.should.equal(walletChain);
      }

      // Use the sibling wallet as the base wallet
      for (const [partyId, credentials] of maticCredentials.entries()) {
        const client = getClient(credentials);
        await client.openWallet();
        maticCredentials[partyId] = client.credentials;
      }
      (await createTssWallet({ ...params(0, maticCredentials), walletName, opts: { chain: 'matic' } })).wallet.id.should.equal(wallet.id);
      for (const partyId of [1, 2]) {
        (await joinTssWallet({ ...params(partyId, maticCredentials), opts: { chain: 'matic' } })).wallet.id.should.equal(wallet.id);
      }
    });

    it('should create a sibling wallet on another network with the copayer xPubKey of that network', async function() {
      const { wallet, credentials } = await createSibling({ chain: 'arb', network: 'testnet' });
      wallet.network.should.equal('sepolia'); // BWS normalizes EVM testnets
      credentials.xPubKey.should.match(/^tpub/);
      credentials.copayerId.should.equal(Utils.xPubToCopayerId('arb', credentials.xPubKey));
      // Same key, only serialized for another network
      new BitcoreLib.HDPublicKey(credentials.xPubKey).publicKey.toString()
        .should.equal(new BitcoreLib.HDPublicKey(baseCredentials[0].xPubKey).publicKey.toString());

      for (const partyId of [1, 2]) {
        const { wallet: joined, credentials } = await joinSibling(partyId, { chain: 'arb', network: 'testnet' });
        joined.id.should.equal(wallet.id);
        credentials.xPubKey.should.match(/^tpub/);
      }
    });
  });


  describe('Signing', function() {
    let sig0;
    let sig1;
    let export0;
    let export1;
    let party0Creds;
    let party1Creds;
    let party2Creds;
    let party0TssKey;
    let party1TssKey;
    let party2TssKey;
    const message = 'hello world';
    const messageHash = BitcoreLib.crypto.Hash.sha256(Buffer.from(message));
    const derivationPath = 'm/0/0';

    function objToBuf(key, value) {
      if (value && value.type === 'Buffer' && Array.isArray(value.data)) {
        return Buffer.from(value.data);
      }
      return value;
    };

    before(async function() {
      ({ tss: party0TssKey } = JSON.parse(fs.readFileSync(`${datadir}/tss-party0.json`).toString(), objToBuf));
      ({ tss: party1TssKey } = JSON.parse(fs.readFileSync(`${datadir}/tss-party1.json`).toString(), objToBuf));
      ({ tss: party2TssKey } = JSON.parse(fs.readFileSync(`${datadir}/tss-party2.json`).toString(), objToBuf));
      party0TssKey = new TssKey(party0TssKey);
      party1TssKey = new TssKey(party1TssKey);
      party2TssKey = new TssKey(party2TssKey);
      party0Creds = party0TssKey.createCredentials(null, { chain, network: 'testnet', m, n, account: 0 });
      party1Creds = party1TssKey.createCredentials(null, { chain, network: 'testnet', m, n, account: 0 });
      party2Creds = party2TssKey.createCredentials(null, { chain, network: 'testnet', m, n, account: 0 });
      await storage.storeTssKeyGenSession({
        doc: {
          id: party0TssKey.metadata.id,
          participants: [
            party0Creds.copayerId,
            party1Creds.copayerId,
            party2Creds.copayerId
          ],
          sharedPublicKey: party0TssKey.keychain.commonKeyChain,
        }
      });
      const client = helpers.newClient(app);
      // for (const tssKey of [party0TssKey, party1TssKey, party2TssKey]) {
      await helpers.createAndJoinWallet(
        [client, client, client],
        [party0TssKey, party1TssKey, party2TssKey],
        m,
        n,
        {
          key: party0TssKey,
          coin: chain.toLowerCase(),
          tssKeyId: party0TssKey.metadata.id
        }
      );
      // }
    });

    it(happyPath('should start a new signing session'), async function() {
      sig1 = new TssSign({
        baseUrl: '/bws/api',
        request: request(app),
        credentials: party1Creds,
        tssKey: party1TssKey,
      });
      const result = await sig1.start({ messageHash, derivationPath });
      should.exist(result);
      result.should.be.instanceOf(TssSign);
      result.should.equal(sig1);
      sig1.id.should.be.a('string');
      sig1.id.should.equal(BitcoreLib.crypto.Hash.sha256sha256(Buffer.from(message)).toString('hex'));
    });

    it(happyPath('should join a signing session'), async function() {
      sig0 = new TssSign({
        baseUrl: '/bws/api',
        request: request(app),
        credentials: party0Creds,
        tssKey: party0TssKey,
      });
      const result = await sig0.start({ messageHash, derivationPath });
      should.exist(result);
      result.should.be.instanceOf(TssSign);
      result.should.equal(sig0);
      sig0.id.should.equal(sig1.id);
    });

    it(happyPath('should emit copayerReady for self on start() and for remote on subscribe()'), async function() {
      const copayerReadyIds: string[] = [];
      const sigA = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: party0Creds, tssKey: party0TssKey });
      const sigB = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: party1Creds, tssKey: party1TssKey });
      sigA.on('copayerReady', (id) => copayerReadyIds.push(id));
      await sigA.start({ id: 'copayer-ready-test', messageHash, derivationPath });
      copayerReadyIds.should.deep.equal([party0Creds.copayerId]);
      await sigB.start({ id: 'copayer-ready-test', messageHash, derivationPath });
      sigA.on('error', (e) => { should.not.exist(e?.message ?? e); });
      const roundsubmitted = new Promise(r => sigA.once('roundsubmitted', r));
      sigA.subscribe({ timeout: 10, iterHandler: () => sigA.unsubscribe() });
      await roundsubmitted;
      copayerReadyIds.should.include(party0Creds.copayerId);
      copayerReadyIds.should.include(party1Creds.copayerId);
    });

    it('should reject too many participants', async function() {
      const sig2 = new TssSign({
        baseUrl: '/bws/api',
        request: request(app),
        credentials: party2Creds,
        tssKey: party2TssKey,
      });
      try {
        await sig2.start({ messageHash, derivationPath });
        throw new Error('Should have thrown');
      } catch (err) {
        err.message.should.include('TSS_MAX_PARTICIPANTS_REACHED');
      }
    });

    it(happyPath('should do round 1'), async function() {
      const response0 = new Promise(r => sig0.once('roundsubmitted', r));
      const response1 = new Promise(r => sig1.once('roundsubmitted', r));
      sig0.on('error', (e) => { should.not.exist(e?.message ?? e); });
      sig1.on('error', (e) => { should.not.exist(e?.message ?? e); });
      sig0.subscribe({ timeout: 10, iterHandler: () => sig0.unsubscribe() });
      sig1.subscribe({ timeout: 10, iterHandler: () => sig1.unsubscribe() });
      const submitted0Round = await response0;
      const submitted1Round = await response1;
      submitted0Round.should.equal(1);
      submitted1Round.should.equal(1);
    });

    it('should export and restore the session', async function() {
      // This test is between rounds 1 & 2 to help debug if the export/restore is working.
      // If round 1 test succeeds but 2 fails, the session restoration may be the reason.

      export0 = sig0.exportSession();
      export1 = sig1.exportSession();
      should.exist(export0);
      should.exist(export1);
      export0.should.be.a('string');
      export1.should.be.a('string');

      sig0 = await new TssSign({
        baseUrl: '/bws/api',
        request: request(app),
        credentials: party0Creds,
        tssKey: party0TssKey,
      }).restoreSession({ session: export0 });

      sig1 = await new TssSign({
        baseUrl: '/bws/api',
        request: request(app),
        credentials: party1Creds,
        tssKey: party1TssKey,
      }).restoreSession({ session: export1 });

      sig0.should.be.instanceOf(TssSign);
      sig1.should.be.instanceOf(TssSign);
    });

    it(happyPath('should do round 2'), async function() {
      const response0 = new Promise(r => sig0.once('roundsubmitted', r));
      const response1 = new Promise(r => sig1.once('roundsubmitted', r));
      sig0.on('error', (e) => { should.not.exist(e?.message ?? e); });
      sig1.on('error', (e) => { should.not.exist(e?.message ?? e); });
      sig0.subscribe({ timeout: 10, iterHandler: () => sig0.unsubscribe() });
      sig1.subscribe({ timeout: 10, iterHandler: () => sig1.unsubscribe() });
      const submitted0Round = await response0;
      const submitted1Round = await response1;
      submitted0Round.should.equal(2);
      submitted1Round.should.equal(2);
    });

    it('should error for a duplicate round message', async function() {
      const sig0 = await new TssSign({
        baseUrl: '/bws/api',
        request: request(app),
        credentials: party0Creds,
        tssKey: party0TssKey,
      }).restoreSession({ session: export0 });
      const emitSpy = sandbox.spy(sig0, 'emit');
      const error = new Promise<Error>(r => sig0.on('error', r));
      sig0.subscribe({ timeout: 10, iterHandler: () => sig0.unsubscribe() });
      const e = await error;
      emitSpy.callCount.should.equal(4);
      emitSpy.args[0][0].should.equal('copayerReady');
      emitSpy.args[1][0].should.equal('roundready');
      emitSpy.args[2][0].should.equal('roundprocessed');
      emitSpy.args[3][0].should.equal('error');
      emitSpy.args[3][1].should.equal(e);
      e.message.should.include('TSS_ROUND_ALREADY_DONE');
    });

    it('should roll back an encrypted signing session without masking the original error', async function() {
      const password = 'encrypted-tss-password';
      party0TssKey.encrypt(password, { iter: 1 });

      try {
        should.not.exist(party0TssKey.keychain.privateKeyShare);

        const encryptedSig = await new TssSign({
          baseUrl: '/bws/api',
          request: request(app),
          credentials: party0Creds,
          tssKey: party0TssKey,
        }).restoreSession({ session: export0, password });

        const error = new Promise<Error>(r => encryptedSig.once('error', r));
        encryptedSig.subscribe({ timeout: 10 });
        const e = await error;
        encryptedSig.unsubscribe();

        e.message.should.include('TSS_ROUND_ALREADY_DONE');
        e.message.should.not.include('password is required');

        const retryError = new Promise<Error>(r => encryptedSig.once('error', r));
        encryptedSig.subscribe({ timeout: 10 });
        const retry = await retryError;
        encryptedSig.unsubscribe();

        retry.message.should.include('TSS_ROUND_ALREADY_DONE');
        retry.message.should.not.include('password is required');
      } finally {
        party0TssKey.decrypt(password);
      }
    });

    it(happyPath('should do round 3'), async function() {
      const response0 = new Promise(r => sig0.once('roundsubmitted', r));
      const response1 = new Promise(r => sig1.once('roundsubmitted', r));
      sig0.on('error', (e) => { should.not.exist(e?.message ?? e); });
      sig1.on('error', (e) => { should.not.exist(e?.message ?? e); });
      sig0.subscribe({ timeout: 10, iterHandler: () => sig0.unsubscribe() });
      sig1.subscribe({ timeout: 10, iterHandler: () => sig1.unsubscribe() });
      const submitted0Round = await response0;
      const submitted1Round = await response1;
      submitted0Round.should.equal(3);
      submitted1Round.should.equal(3);
    });

    it(happyPath('should do round 4'), async function() {
      // round 4 does not emit a roundsubmitted event b/c the signature is ready
      const response0 = new Promise(r => sig0.once('roundprocessed', r));
      const response1 = new Promise(r => sig1.once('roundprocessed', r));
      const signature = new Promise(r => sig1.once('signature', r));
      const complete = new Promise(r => sig0.once('complete', r));
      sig0.on('error', (e) => { should.not.exist(e?.message ?? e); });
      sig1.on('error', (e) => { should.not.exist(e?.message ?? e); });
      sig0.subscribe({ timeout: 10, iterHandler: () => sig0.unsubscribe() });
      sig1.subscribe({ timeout: 10, iterHandler: () => sig1.unsubscribe() });
      const processed0Round = await response0;
      const processed1Round = await response1;
      processed0Round.should.equal(4);
      processed1Round.should.equal(4);
      // ensure that the rounds are completed so-as to prevent
      await complete;
      const sig = await signature;
      should.exist(sig);
    });

    it(happyPath('should have the signature'), async function() {
      const sig = sig0.getSignature();
      should.exist(sig);
      sig.r.should.be.a('string');
      sig.s.should.be.a('string');
      sig.v.should.be.a('number');
      sig.pubKey.should.be.a('string');
    });

    it(happyPath('should have stored the signature'), async function() {
      // Sessions belong to the wallet of the copayer who signs, as the server finds it from the copayer lookup
      const { walletId } = await storage.fetchCopayerLookup(party0Creds.copayerId);
      const session = await storage.fetchTssSigSession({ walletId, id: sig0.id });
      const sig = sig0.getSignature();
      should.exist(session.signature);
      session.signature.should.deep.equal(sig);
    });

    it('should have a matchin pubKey with bitcore', function() {
      const sig = sig0.getSignature();
      const xpub = party0TssKey.getXPubKey();
      const pubKey = BitcoreLib.HDPublicKey(xpub).deriveChild(derivationPath || 'm').publicKey.toString('hex');
      sig.pubKey.should.equal(pubKey);
    });

    it('should not export a completed session', function() {
      should.throw(() => { sig0.exportSession(); }, /Cannot export a completed session/);
    });

    it('should cleanly handle a subscription to a finished session', async function() {
      sandbox.spy(sig0, 'emit');
      const complete = new Promise(r => sig0.once('complete', r));
      sig0.on('error', (e) => { should.not.exist(e?.message ?? e); });
      sig0.subscribe({ timeout: 10, iterHandler: () => sig0.unsubscribe() });
      await complete;
      sig0.emit.args.filter(o => o[0] === 'roundready').length.should.equal(0);
      sig0.emit.args.filter(o => o[0] === 'signature').length.should.equal(1);
      sig0.emit.args.filter(o => o[0] === 'complete').length.should.equal(1);
    });

    it('should emit the signature for an outdated local but finished remote session', async function() {
      const sig0 = await new TssSign({
        baseUrl: '/bws/api',
        request: request(app),
        credentials: party0Creds,
        tssKey: party0TssKey,
      }).restoreSession({ session: export0 });
      const emitSpy = sandbox.spy(sig0, 'emit');
      const signature = new Promise(r => sig0.once('signature', r));
      const complete = new Promise(r => sig0.once('complete', r));
      sig0.subscribe({ timeout: 10, iterHandler: () => sig0.unsubscribe() });
      const sig = await signature;
      await complete;
      should.exist(sig);
      emitSpy.args.filter(o => o[0] === 'roundready').length.should.equal(1);
      emitSpy.args.filter(o => o[0] === 'roundprocessed').length.should.equal(1);
      emitSpy.args.filter(o => o[0] === 'roundsubmitted').length.should.equal(0); // b/c body.signature exists
    });

    it('should sign a message with a custom id', async function() {
      const sig0 = new TssSign({
        baseUrl: '/bws/api',
        request: request(app),
        credentials: party0Creds,
        tssKey: party0TssKey,
      });
      const sig2 = new TssSign({
        baseUrl: '/bws/api',
        request: request(app),
        credentials: party2Creds,
        tssKey: party2TssKey,
      });
      const id = 'my-custom-id';
      await sig0.start({ id, messageHash, derivationPath });
      await sig2.start({ id, messageHash, derivationPath });
      const complete0 = new Promise(r => sig0.once('complete', r));
      const complete2 = new Promise(r => sig2.once('complete', r));
      sig0.subscribe({ timeout: 10 });
      sig2.subscribe({ timeout: 10 });
      await Promise.all([complete0, complete2]);
      const sig = sig0.getSignature();
      should.exist(sig);
    });

    it('should error on a duplicate session id', async function() {
      const sig0 = new TssSign({
        baseUrl: '/bws/api',
        request: request(app),
        credentials: party0Creds,
        tssKey: party0TssKey,
      });
      try {
        await sig0.start({ messageHash });
        throw new Error('Should have thrown');
      } catch (err) {
        err.message.should.include('TSS_ROUND_ALREADY_DONE');
      }
    });

    it('should let independent wallets sign the same message at the same time', async function() {
      this.timeout(30000);
      // Another wallet, with its own key, for 2 new parties
      const keygens = [0, 1].map(() => new TssKeyGen({
        chain,
        network,
        baseUrl: '/bws/api',
        request: request(app),
        key: new Key({ seedType: 'new' })
      }));
      await keygens[0].newKey({ m: 2, n: 2 });
      const code = await keygens[0].createJoinCode({ partyId: 1, partyPubKey: keygens[1].getAuthPublicKey() });
      await keygens[1].joinKey({ code });
      try {
        const wallets = keygens.map(keygen => new Promise((resolve, reject) => {
          keygen.once('wallet', resolve);
          keygen.on('error', reject);
        }));
        keygens[0].subscribe({ timeout: 10, walletName: 'Other TSS wallet', copayerName: 'other0' });
        keygens[1].subscribe({ timeout: 10, copayerName: 'other1' });
        await Promise.all(wallets);
      } finally {
        for (const keygen of keygens) {
          keygen.unsubscribe();
        }
      }
      const otherTssKeys = keygens.map(keygen => keygen.getTssKey()!);

      const newSigner = (credentials, tssKey: TssKey) => new TssSign({ baseUrl: '/bws/api', request: request(app), credentials, tssKey });
      const wallet = [newSigner(party0Creds, party0TssKey), newSigner(party1Creds, party1TssKey)];
      const otherWallet = otherTssKeys.map(tssKey =>
        newSigner(tssKey.createCredentials(null, { chain: chain.toLowerCase(), network, account: 0 }), tssKey));
      const messageHash = BitcoreLib.crypto.Hash.sha256(Buffer.from('signed by two wallets at once'));

      // Both wallets' first signers start before either second signer joins, so both ceremonies are open at once
      for (const signer of [wallet[0], otherWallet[0], wallet[1], otherWallet[1]]) {
        await signer.start({ messageHash, derivationPath });
      }
      const signers = [...wallet, ...otherWallet];
      for (const signer of signers) {
        signer.id.should.equal(wallet[0].id);
      }

      try {
        await Promise.all(signers.map(signer => new Promise((resolve, reject) => {
          signer.once('complete', resolve);
          signer.on('error', reject);
          signer.subscribe({ timeout: 10 });
        })));
      } finally {
        for (const signer of signers) {
          signer.unsubscribe();
        }
      }

      const pubKey = (tssKey: TssKey) => BitcoreLib.HDPublicKey(tssKey.getXPubKey()).deriveChild(derivationPath).publicKey.toString('hex');
      pubKey(party0TssKey).should.not.equal(pubKey(otherTssKeys[0]));
      for (const signer of wallet) {
        signer.getSignature().pubKey.should.equal(pubKey(party0TssKey));
      }
      for (const signer of otherWallet) {
        signer.getSignature().pubKey.should.equal(pubKey(otherTssKeys[0]));
      }
    });

  });

  describe('TssKey', function() {
    const expectedPrivateKeyShare = Buffer.from('aabbccdd00112233aabbccdd00112233aabbccdd00112233aabbccdd00112233', 'hex');
    const expectedReducedPrivateKeyShare = Buffer.from('11223344aabbccdd11223344aabbccdd11223344aabbccdd11223344aabbccdd', 'hex');

    function createTssKey(): TssKey {
      const key = new Key({ seedType: 'new' });
      return new TssKey({
        ...key.toObj(),
        keychain: {
          privateKeyShare: expectedPrivateKeyShare,
          privateKeyShareEncrypted: null,
          reducedPrivateKeyShare: expectedReducedPrivateKeyShare,
          reducedPrivateKeyShareEncrypted: null,
          commonKeyChain: '03' + 'aabbccdd00112233'.repeat(6),
        },
        metadata: { id: 'test-tss-id', m: 2, n: 3, partyId: 0 },
      });
    }

    describe('toObj', function() {
      describe('buffer serialization', function () {
        function assertKeychainBuffers(tssKey: TssKey) {
          Buffer.isBuffer(tssKey.keychain.privateKeyShare).should.be.true;
          Buffer.isBuffer(tssKey.keychain.reducedPrivateKeyShare).should.be.true;
        }

        it('should return Buffer instances in the keychain after toObj()', function () {
          const tssKey = createTssKey();
          assertKeychainBuffers(tssKey);
          Buffer.compare(tssKey.keychain.privateKeyShare, expectedPrivateKeyShare).should.equal(0);
          Buffer.compare(tssKey.keychain.reducedPrivateKeyShare, expectedReducedPrivateKeyShare).should.equal(0);

          const exported = tssKey.toObj();

          Buffer.isBuffer(exported.keychain.privateKeyShare).should.be.true;
          Buffer.isBuffer(exported.keychain.reducedPrivateKeyShare).should.be.true;

          // Ensure that the exported buffers are not the same references as the original TssKey buffers
          exported.keychain.privateKeyShare.should.not.equal(tssKey.keychain.privateKeyShare);
          exported.keychain.reducedPrivateKeyShare.should.not.equal(tssKey.keychain.reducedPrivateKeyShare);
        });

        it('should preserve buffer contents after toObj()', function () {
          const tssKey = createTssKey();
          assertKeychainBuffers(tssKey);

          const exported = tssKey.toObj();

          Buffer.isBuffer(exported.keychain.privateKeyShare).should.be.true;
          Buffer.isBuffer(exported.keychain.reducedPrivateKeyShare).should.be.true;

          Buffer.compare(exported.keychain.privateKeyShare, expectedPrivateKeyShare).should.equal(0);
          Buffer.compare(exported.keychain.reducedPrivateKeyShare, expectedReducedPrivateKeyShare).should.equal(0);
        });

        it('should survive a full JSON.stringify → JSON.parse round-trip', function () {
          const tssKey = createTssKey();
          assertKeychainBuffers(tssKey);

          const exported = tssKey.toObj();
          const serialized = JSON.stringify(exported);
          const loaded = JSON.parse(serialized, (key, value) => {
            if (value && value.type === 'Buffer' && Array.isArray(value.data)) {
              return Buffer.from(value.data);
            }
            return value;
          });

          Buffer.isBuffer(loaded.keychain.privateKeyShare).should.be.true;
          Buffer.isBuffer(loaded.keychain.reducedPrivateKeyShare).should.be.true;

          Buffer.compare(loaded.keychain.privateKeyShare, expectedPrivateKeyShare).should.equal(0);
          Buffer.compare(loaded.keychain.reducedPrivateKeyShare, expectedReducedPrivateKeyShare).should.equal(0);
        });

        it('should allow constructing a new TssKey from toObj() output with valid Buffers', function () {
          const tssKey = createTssKey();
          assertKeychainBuffers(tssKey);

          const exported = tssKey.toObj();
          const reconstructed = new TssKey(exported);

          assertKeychainBuffers(reconstructed);
          Buffer.compare(reconstructed.keychain.privateKeyShare, expectedPrivateKeyShare).should.equal(0);
          Buffer.compare(reconstructed.keychain.reducedPrivateKeyShare, expectedReducedPrivateKeyShare).should.equal(0);
        });
      });
    });
  });

  describe('Client Versions', function() {
    // Intercepts Request.prototype.post and overrides the `version` field.
    // Pass `undefined` to omit version entirely (simulates pre-v1.1 legacy clients).
    function stubPostVersion(version: number | undefined) {
      const origPost = Request.prototype.post;
      sandbox.stub(Request.prototype, 'post').callsFake(function(url, body: any, cb) {
        if (version !== undefined) {
          return origPost.call(this, url, { ...body, version }, cb);
        } else {
          const { version: _v, ...rest } = body;
          return origPost.call(this, url, rest, cb);
        }
      });
    }

    describe('Key Generation', function() {
      it('should reject a too-old client version', async function() {
        stubPostVersion(0.9);
        const key = new Key({ seedType: 'new' });
        const tss = new TssKeyGen({ chain, network, baseUrl: '/bws/api', request: request(app), key });
        try {
          await tss.newKey({ m, n });
          throw new Error('Should have thrown');
        } catch (err) {
          err.name.should.include('UPGRADE_NEEDED');
        }
      });

      it('should reject a too-new client version', async function() {
        stubPostVersion(2.0);
        const key = new Key({ seedType: 'new' });
        const tss = new TssKeyGen({ chain, network, baseUrl: '/bws/api', request: request(app), key });
        try {
          await tss.newKey({ m, n });
          throw new Error('Should have thrown');
        } catch (err) {
          err.name.should.include('UPGRADE_NEEDED');
          err.message.should.include('TSS version too new');
        }
      });

      it('should accept a legacy client that omits the version field', async function() {
        // Pre-v1.1 clients did not send the version; the server defaults to 1.0
        stubPostVersion(undefined);
        const key = new Key({ seedType: 'new' });
        const tss = new TssKeyGen({ chain, network, baseUrl: '/bws/api', request: request(app), key });
        const result = await tss.newKey({ m, n });
        should.exist(result);
        result.should.equal(tss);
      });

      it('should reject a version mismatch when joining a session', async function() {
        // Party 0 creates with current version (1.1); party 1 tries to join with old version (1.0)
        const party0Key = new Key({ seedType: 'new' });
        const party1Key = new Key({ seedType: 'new' });
        const tss0 = new TssKeyGen({ chain, network, baseUrl: '/bws/api', request: request(app), key: party0Key });
        await tss0.newKey({ m, n }); // real version, creates session with schemeVersion 1.1

        const joinCode = await tss0.createJoinCode({
          partyId: 1,
          partyPubKey: party1Key.createCredentials(null, { network, n: 1, account: 0 }).requestPubKey
        });

        stubPostVersion(1.0);
        const tss1 = new TssKeyGen({ chain, network, baseUrl: '/bws/api', request: request(app), key: party1Key });
        try {
          await tss1.joinKey({ code: joinCode });
          throw new Error('Should have thrown');
        } catch (err) {
          err.message.should.include('TSS_MISMATCH_VERSION');
        }
      });
    });

    describe('Signing', function() {
      let vParty0TssKey: TssKey;
      let vParty1TssKey: TssKey;
      let vParty0Creds: Credentials;
      let vParty1Creds: Credentials;
      const vMessageHash = BitcoreLib.crypto.Hash.sha256(Buffer.from('client-version-test'));
      const vDerivPath = 'm/0/0';

      function objToBuf(_key, value) {
        if (value && value.type === 'Buffer' && Array.isArray(value.data)) {
          return Buffer.from(value.data);
        }
        return value;
      }

      before(async function() {
        ({ tss: vParty0TssKey } = JSON.parse(fs.readFileSync(`${datadir}/tss-party0.json`).toString(), objToBuf));
        ({ tss: vParty1TssKey } = JSON.parse(fs.readFileSync(`${datadir}/tss-party1.json`).toString(), objToBuf));
        vParty0TssKey = new TssKey(vParty0TssKey);
        vParty1TssKey = new TssKey(vParty1TssKey);
        vParty0Creds = vParty0TssKey.createCredentials(null, { chain, network: 'testnet', account: 0 });
        vParty1Creds = vParty1TssKey.createCredentials(null, { chain, network: 'testnet', account: 0 });
        
        // Wallets for these keys were already created in the Signing suite's before()
        // The below is in case of testing a .only run of this suite.
        const session = await storage.fetchTssKeyGenSession({ id: vParty0TssKey.metadata.id });
        if (!session) {
          await storage.storeTssKeyGenSession({
            doc: {
              id: vParty0TssKey.metadata.id,
              participants: [
                vParty0Creds.copayerId,
                vParty1Creds.copayerId
              ],
              sharedPublicKey: vParty0TssKey.keychain.commonKeyChain,
            }
          });
        
          const client = helpers.newClient(app);
          for (const tssKey of [vParty0TssKey, vParty1TssKey]) {
            await helpers.createAndJoinWallet(
              [client, client, client],
              [tssKey],
              1,
              1,
              {
                key: tssKey,
                coin: chain.toLowerCase(),
                tssKeyId: tssKey.metadata.id
              }
            );
          }
        }
      });

      it('should reject a too-old client version', async function() {
        stubPostVersion(0.9);
        const sig = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: vParty0Creds, tssKey: vParty0TssKey });
        try {
          await sig.start({ id: 'version-old-sign', messageHash: vMessageHash, derivationPath: vDerivPath });
          throw new Error('Should have thrown');
        } catch (err) {
          err.name.should.include('UPGRADE_NEEDED');
        }
      });

      it('should reject a too-new client version', async function() {
        stubPostVersion(2.0);
        const sig = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: vParty0Creds, tssKey: vParty0TssKey });
        try {
          await sig.start({ id: 'version-new-sign', messageHash: vMessageHash, derivationPath: vDerivPath });
          throw new Error('Should have thrown');
        } catch (err) {
          err.name.should.include('UPGRADE_NEEDED');
          err.message.should.include('TSS version too new');
        }
      });

      it('should accept a legacy client that omits the version field', async function() {
        // Pre-v1.1 clients did not send the version; the server defaults to 1.0
        stubPostVersion(undefined);
        const sig0 = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: vParty0Creds, tssKey: vParty0TssKey });
        const sig1 = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: vParty1Creds, tssKey: vParty1TssKey });
        await sig0.start({ id: 'version-legacy-sign', messageHash: vMessageHash, derivationPath: vDerivPath });
        await sig1.start({ id: 'version-legacy-sign', messageHash: vMessageHash, derivationPath: vDerivPath });
        // No error: server treats missing version as 1.0, both sessions match
      });

      it('should reject a version mismatch when joining a signing session', async function() {
        // Party 0 creates with current version (1.1); party 1 tries to join with old version (1.0)
        const sig0 = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: vParty0Creds, tssKey: vParty0TssKey });
        await sig0.start({ id: 'version-mismatch-sign', messageHash: vMessageHash, derivationPath: vDerivPath });

        stubPostVersion(1.0);
        const sig1 = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: vParty1Creds, tssKey: vParty1TssKey });
        try {
          await sig1.start({ id: 'version-mismatch-sign', messageHash: vMessageHash, derivationPath: vDerivPath });
          throw new Error('Should have thrown');
        } catch (err) {
          err.message.should.include('TSS_MISMATCH_VERSION');
        }
      });
    });
  });

  describe('Session Expiration', function() {
    // Stubs Date.now() past the server's 20-minute default time limit
    function simulateExpiry(mins) {
      const now = Date.now();
      sandbox.stub(Date, 'now').returns(now + mins * 60 * 1000);
    }

    describe('Key Generation', function() {
      let tss0: TssKeyGen;
      let tss1: TssKeyGen;
      let tss2: TssKeyGen;

      beforeEach(async function() {
      });

      it('should emit an error when subscribing to an expired keygen session', async function() {
        const data = JSON.parse(fs.readFileSync(`${datadir}/initialKeyGenState.json`).toString());
        const key0 = new Key({ seedType: 'mnemonic', seedData: data.party0Mnemonic });
        const key1 = new Key({ seedType: 'mnemonic', seedData: data.party1Mnemonic });
        const key2 = new Key({ seedType: 'mnemonic', seedData: data.party2Mnemonic });
        tss0 = new TssKeyGen({ chain, network, baseUrl: '/bws/api', request: request(app), key: key0 });
        tss1 = new TssKeyGen({ chain, network, baseUrl: '/bws/api', request: request(app), key: key1 });
        tss2 = new TssKeyGen({ chain, network, baseUrl: '/bws/api', request: request(app), key: key2 });
        await tss0.restoreSession({ session: data.party0Session });
        await tss1.restoreSession({ session: data.party1Session });
        await tss2.restoreSession({ session: data.party2Session });
        await storage.storeTssKeyGenSession({ doc: data.keygenModel });

        simulateExpiry(BwsDefaults.TSS_KEYGEN_TIME_LIMIT + 1); // 1 minute past the default limit

        const error0 = new Promise<IErrorSpec>(r => tss0.once('error', (e) => { tss0.unsubscribe(); r(e); }));
        tss0.subscribe({ timeout: 10, iterHandler: () => tss0.unsubscribe() });
        const error1 = new Promise<Error>(r => tss1.once('error', (e) => { tss1.unsubscribe(); r(e); }));
        tss1.subscribe({ timeout: 10, iterHandler: () => tss1.unsubscribe() });
        const error2 = new Promise<Error>(r => tss2.once('error', (e) => { tss2.unsubscribe(); r(e); }));
        tss2.subscribe({ timeout: 10, iterHandler: () => tss2.unsubscribe() });
        
        const err0 = await error0;
        err0.name.should.include('TSS_SESSION_EXPIRED');
        const err1 = await error1;
        err1.name.should.include('TSS_SESSION_EXPIRED');
        const err2 = await error2;
        err2.name.should.include('TSS_SESSION_EXPIRED');
      });

      it('should not expire a session before the time limit is reached', async function() {
        const key = new Key({ seedType: 'new' });
        const tss = new TssKeyGen({ chain, network, baseUrl: '/bws/api', request: request(app), key });
        await tss.newKey({ m, n });

        simulateExpiry(BwsDefaults.TSS_KEYGEN_TIME_LIMIT - 1); // 1 minute before the default limit

        // If the session were expired, an error event would fire and fail this test
        tss.on('error', (e) => { should.not.exist(e?.message ?? e); });
        await new Promise<void>(r => tss.subscribe({ timeout: 10, iterHandler: () => { tss.unsubscribe(); r(); } }));
      });
    });

    describe('Signing', function() {
      let eParty0TssKey: TssKey;
      let eParty1TssKey: TssKey;
      let eParty0Creds;
      let eParty1Creds;
      const eMessageHash = BitcoreLib.crypto.Hash.sha256(Buffer.from('expiry-test'));
      const eDerivPath = 'm/0/0';

      function objToBuf(_key, value) {
        if (value && value.type === 'Buffer' && Array.isArray(value.data)) {
          return Buffer.from(value.data);
        }
        return value;
      }

      before(async function() {
        ({ tss: eParty0TssKey } = JSON.parse(fs.readFileSync(`${datadir}/tss-party0.json`).toString(), objToBuf));
        ({ tss: eParty1TssKey } = JSON.parse(fs.readFileSync(`${datadir}/tss-party1.json`).toString(), objToBuf));
        eParty0TssKey = new TssKey(eParty0TssKey);
        eParty1TssKey = new TssKey(eParty1TssKey);
        eParty0Creds = eParty0TssKey.createCredentials(null, { chain, network: 'testnet', account: 0 });
        eParty1Creds = eParty1TssKey.createCredentials(null, { chain, network: 'testnet', account: 0 });

        // Wallets for these keys were already created in the Signing suite's before()
        // The below is in case of testing a .only run of this suite.
        const session = await storage.fetchTssKeyGenSession({ id: eParty0TssKey.metadata.id });
        if (!session) {
          await storage.storeTssKeyGenSession({
            doc: {
              id: eParty0TssKey.metadata.id,
              participants: [eParty0Creds.copayerId, eParty1Creds.copayerId],
              sharedPublicKey: eParty0TssKey.keychain.commonKeyChain,
            }
          });
          const client = helpers.newClient(app);
          for (const tssKey of [eParty0TssKey, eParty1TssKey]) {
            await helpers.createAndJoinWallet(
              [client, client, client],
              [tssKey],
              1,
              1,
              { key: tssKey, coin: chain.toLowerCase(), tssKeyId: tssKey.metadata.id }
            );
          }
        }
      });

      it('should emit an error when subscribing to an expired signing session', async function() {
        const sig0 = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: eParty0Creds, tssKey: eParty0TssKey });
        const sig1 = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: eParty1Creds, tssKey: eParty1TssKey });
        await sig0.start({ id: 'expiry-sign', messageHash: eMessageHash, derivationPath: eDerivPath });
        await sig1.start({ id: 'expiry-sign', messageHash: eMessageHash, derivationPath: eDerivPath });

        simulateExpiry(BwsDefaults.TSS_SIGGEN_TIME_LIMIT + 1); // 1 minute past the default limit

        const error = new Promise<IErrorSpec>(r => sig0.once('error', (e) => { sig0.unsubscribe(); r(e); }));
        sig0.subscribe({ timeout: 10, iterHandler: () => sig0.unsubscribe() });
        const err = await error;
        err.name.should.include('TSS_SESSION_EXPIRED');
      });

      it('should not expire a signing session before the time limit is reached', async function() {
        const sig0 = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: eParty0Creds, tssKey: eParty0TssKey });
        const sig1 = new TssSign({ baseUrl: '/bws/api', request: request(app), credentials: eParty1Creds, tssKey: eParty1TssKey });
        await sig0.start({ id: 'expiry-sign-valid', messageHash: eMessageHash, derivationPath: eDerivPath });
        await sig1.start({ id: 'expiry-sign-valid', messageHash: eMessageHash, derivationPath: eDerivPath });

        simulateExpiry(BwsDefaults.TSS_SIGGEN_TIME_LIMIT - 1); // 1 minute before the default limit

        const response0 = new Promise(r => sig0.once('roundsubmitted', r));
        const response1 = new Promise(r => sig1.once('roundsubmitted', r));
        sig0.on('error', (e) => { should.not.exist(e?.message ?? e); });
        sig1.on('error', (e) => { should.not.exist(e?.message ?? e); });
        sig0.subscribe({ timeout: 10, iterHandler: () => sig0.unsubscribe() });
        sig1.subscribe({ timeout: 10, iterHandler: () => sig1.unsubscribe() });
        const round0 = await response0;
        const round1 = await response1;
        round0.should.equal(1);
        round1.should.equal(1);
      });
    });
  });
});