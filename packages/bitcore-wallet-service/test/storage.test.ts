'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import mongodb from 'mongodb';
import sinon from 'sinon';
import { setImmediate as nextTurn } from 'node:timers/promises';
import util from 'util';
import logger from '../src/lib/logger';
import { Storage } from '../src/lib/storage';
import * as Model from '../src/lib/model';
import { TssSigGenModel } from '../src/lib/model/tsssign';
import config from './test-config';
import helpers from './integration/helpers';

const should = chai.should();

describe('Storage.createIndexes for tss_sign', function() {
  const sandbox = sinon.createSandbox();
  let createIndex: sinon.SinonStub;
  let dropIndex: sinon.SinonStub;
  let warn: sinon.SinonStub;
  let error: sinon.SinonStub;

  beforeEach(function() {
    createIndex = sandbox.stub().resolves();
    dropIndex = sandbox.stub().resolves();
    warn = sandbox.stub(logger, 'warn');
    error = sandbox.stub(logger, 'error');
  });

  afterEach(function() {
    sandbox.restore();
  });

  function startIndexCreation() {
    const otherCollection = {
      createIndex: sandbox.stub().resolves(),
      dropIndex: sandbox.stub().resolves()
    };
    const db = {
      collection: (name: string) => name === Storage.collections.TSS_SIGN
        ? { createIndex, dropIndex }
        : otherCollection
    };
    should.not.exist(Storage.createIndexes(db));
    return nextTurn();
  }

  it('should return immediately and keep id_1 until the unique wallet index is ready', async function() {
    let finishBuild!: () => void;
    createIndex.returns(new Promise<void>(resolve => { finishBuild = resolve; }));
    await startIndexCreation();
    sinon.assert.calledOnceWithExactly(createIndex, { walletId: 1, id: 1 }, { unique: true });
    sinon.assert.notCalled(dropIndex);

    finishBuild();
    await nextTurn();
    sinon.assert.calledOnceWithExactly(dropIndex, 'id_1');
  });

  it('should report a failed build and leave id_1 in place', async function() {
    const err = new Error('index build failed');
    createIndex.rejects(err);
    await startIndexCreation();
    sinon.assert.notCalled(dropIndex);
    sinon.assert.calledWith(error, sinon.match.string, err);
  });

  for (const code of [26, 27]) {
    it(`should ignore a missing collection or index when dropping id_1 (code ${code})`, async function() {
      dropIndex.rejects({ code });
      await startIndexCreation();
      sinon.assert.calledOnce(dropIndex);
      sinon.assert.notCalled(warn);
      sinon.assert.notCalled(error);
    });
  }

  it('should warn if dropping id_1 fails unexpectedly', async function() {
    const err = new Error('drop failed');
    dropIndex.rejects(err);
    await startIndexCreation();
    sinon.assert.calledWith(warn, sinon.match.string, err);
    sinon.assert.notCalled(error);
  });
});

describe('Storage', function() {
  let client: mongodb.MongoClient;
  let storage: Storage;
  before(function(done) {
    mongodb.MongoClient.connect(config.mongoDb.uri, { useUnifiedTopology: true }, function(err, inclient) {
      if (err) throw err;
      client = inclient;
      const db1 = client.db(config.mongoDb.dbname);
      storage = new Storage({
        db: db1,
      });
      done();
    });
  });
  beforeEach(function(done) {
    if (!client) return done();
    const db1 = client.db(config.mongoDb.dbname);
    db1.dropDatabase(function(err) {
      return done();
    });
  });

  describe('createIndexes', function() {
    const id = 'session';
    const message = (round: number) => ({ round, partyId: 0, publicKey: 'key', broadcastMessages: [], p2pMessages: [] });

    /** Run the production index setup, which returns before its index work is done, and wait for that work */
    async function createIndexes(db: mongodb.Db) {
      const collectionPrototype: mongodb.Collection = Object.getPrototypeOf(db.collection(Storage.collections.TSS_SIGN));
      const createIndex = sinon.spy(collectionPrototype, 'createIndex');
      const dropIndex = sinon.spy(collectionPrototype, 'dropIndex');
      try {
        Storage.createIndexes(db);
        // The id_1 drop is chained to its build, so it has started by the time every build has settled
        await Promise.allSettled(createIndex.returnValues);
        await Promise.allSettled(dropIndex.returnValues);
      } finally {
        createIndex.restore();
        dropIndex.restore();
      }
    }

    it('should replace the former unique id index with a per-wallet one and keep legacy sessions', async function() {
      const db = client.db(config.mongoDb.dbname);
      const tssSign = db.collection(Storage.collections.TSS_SIGN);
      await tssSign.createIndex({ id: 1 }, { unique: true });
      // Sessions stored before the upgrade have no walletId
      await tssSign.insertMany(['legacy1', 'legacy2'].map(id => {
        const doc: Partial<TssSigGenModel> = TssSigGenModel.create({ id, walletId: 'none', message: message(0), m: 2, copayerId: 'copayer', version: 1.1 });
        delete doc.walletId;
        return doc;
      }));
      const legacy = await tssSign.find().sort({ id: 1 }).toArray();

      await createIndexes(db);
      const indexes = await tssSign.indexes();
      indexes.filter(i => i.name !== '_id_').map(({ name, key, unique }) => ({ name, key: Object.entries(key), unique })).should.deep.equal([
        { name: 'walletId_1_id_1', key: [['walletId', 1], ['id', 1]], unique: true }
      ]);
      (await tssSign.find().sort({ id: 1 }).toArray()).should.deep.equal(legacy);

      for (const walletId of ['walletA', 'walletB']) {
        await storage.storeTssSigSession({ doc: TssSigGenModel.create({ id, walletId, message: message(0), m: 1, copayerId: walletId, version: 1.1 }) });
      }
      const duplicate = TssSigGenModel.create({ id, walletId: 'walletA', message: message(0), m: 1, copayerId: 'other', version: 1.1 });
      const err = await storage.storeTssSigSession({ doc: duplicate }).catch(e => e);
      err.code.should.equal(11000);
      err.message.should.match(/E11000/);
      const sessions = await tssSign.find().sort({ id: 1, walletId: 1 }).toArray();
      sessions.map(s => [s.id, s.walletId]).should.deep.equal([['legacy1', undefined], ['legacy2', undefined], [id, 'walletA'], [id, 'walletB']]);

      // Index setup runs on every start, so repeating it must leave the migrated indexes and sessions as they are
      await createIndexes(db);
      (await tssSign.indexes()).should.deep.equal(indexes);
      (await tssSign.find().sort({ id: 1, walletId: 1 }).toArray()).should.deep.equal(sessions);
    });
  });

  describe('Store & fetch wallet', function() {
    it('should correctly store and fetch wallet', function(done) {
      const wallet = Model.Wallet.create({
        id: '123',
        name: 'my wallet',
        m: 2,
        n: 3,
        coin: 'btc',
        chain: 'btc',
        network: 'livenet',
        pubKey: '',
        singleAddress: false,
        derivationStrategy: 'BIP45',
        addressType: 'P2SH',
      });
      should.exist(wallet);
      storage.storeWallet(wallet, function(err) {
        should.not.exist(err);
        storage.fetchWallet('123', function(err, w) {
          should.not.exist(err);
          should.exist(w);
          w!.id.should.equal(wallet.id);
          w!.name.should.equal(wallet.name);
          w!.m.should.equal(wallet.m);
          w!.n.should.equal(wallet.n);
          done();
        });
      });
    });
    it('should not return error if wallet not found', function(done) {
      storage.fetchWallet('123', function(err, w) {
        should.not.exist(err);
        should.not.exist(w);
        done();
      });
    });
  });

  describe('Copayer lookup', function() {
    it('should correctly store and fetch copayer lookup', function(done) {
      const wallet = Model.Wallet.create({
        id: '123',
        name: 'my wallet',
        m: 2,
        n: 3,
        coin: 'btc',
        chain: 'btc',
        network: 'livenet',
        pubKey: '',
        singleAddress: false,
        derivationStrategy: 'BIP45',
        addressType: 'P2SH',
      });
      for (let i = 0; i < 3; i++) {
        const copayer = Model.Copayer.create({
          coin: 'btc',
          name: 'copayer ' + i,
          xPubKey: 'xPubKey ' + i,
          requestPubKey: 'requestPubKey ' + i,
          signature: 'xxx',
        });
        wallet.addCopayer(copayer);
      }

      should.exist(wallet);
      storage.storeWalletAndUpdateCopayersLookup(wallet, function(err) {
        should.not.exist(err);
        storage.fetchCopayerLookup(wallet.copayers[1].id).then(lookup => {
          should.exist(lookup);
          lookup!.walletId.should.equal('123');
          lookup!.requestPubKeys[0].key.should.equal('requestPubKey 1');
          lookup!.requestPubKeys[0].signature.should.equal('xxx');
          done();
        }).catch(err => done(err));
      });
    });
    it('should not return error if copayer not found', function(done) {
      storage.fetchCopayerLookup('2').then(lookup => {
        should.not.exist(lookup);
        done();
      }).catch(err => done(err));
    });
  });

  describe.skip('Advertisements', function() {
    // not yet implemented
  });

  describe('Transaction proposals', function() {
    let wallet, proposals;

    beforeEach(async function() {
      wallet = Model.Wallet.create({
        id: '123',
        name: 'my wallet',
        m: 2,
        n: 3,
        coin: 'btc',
        chain: 'btc',
        network: 'livenet',
        pubKey: '',
        singleAddress: false,
        derivationStrategy: 'BIP45',
        addressType: 'P2SH',
      });
      for (let i = 0; i < 3; i++) {
        const copayer = Model.Copayer.create({
          coin: 'btc',
          name: 'copayer ' + i,
          xPubKey: 'xPubKey ' + i,
          requestPubKey: 'requestPubKey ' + i,
          signature: 'signarture ' + i,
        });
        wallet.addCopayer(copayer);
      }
      should.exist(wallet);
      await util.promisify(storage.storeWalletAndUpdateCopayersLookup).call(storage, wallet);

      proposals = [];
      for (let i = 0; i < 4; i++) {
        const tx = Model.TxProposal.create({
          walletId: '123',
          coin: 'btc',
          network: 'livenet',
          outputs: [{
            toAddress: '18PzpUFkFZE8zKWUPvfykkTxmB9oMR8qP7',
            amount: i + 100,
          }],
          feePerKb: 100e2,
          creatorId: wallet.copayers[0].id,
        });
        if (i % 2 == 0) {
          tx.status = 'pending';
          tx.isPending().should.be.true;
        } else {
          tx.status = 'rejected';
          tx.isPending().should.be.false;
        }
        tx.txid = 'txid' + i;
        proposals.push(tx);
      }
      for (const tx of proposals) {
        await util.promisify(storage.storeTx).call(storage, '123', tx);
      }
    });
    it('should fetch tx', function(done) {
      storage.fetchTx('123', proposals[0].id, function(err, tx) {
        should.not.exist(err);
        should.exist(tx);
        tx!.id.should.equal(proposals[0].id);
        tx!.walletId.should.equal(proposals[0].walletId);
        tx!.creatorName.should.equal('copayer 0');
        done();
      });
    });
    it('should fetch tx by hash', function(done) {
      storage.fetchTxByHash('txid0', function(err, tx) {
        should.not.exist(err);
        should.exist(tx);
        tx.id.should.equal(proposals[0].id);
        tx.walletId.should.equal(proposals[0].walletId);
        tx.creatorName.should.equal('copayer 0');
        done();
      });
    });

    it('should fetch tx by hash scoped to wallet, disambiguating duplicate txids across wallets', async function() {
      // A second, unrelated wallet with its own proposal reusing 'txid0'. The
      // txid index is non-unique, so this can happen in production; the
      // scoped method must still resolve deterministically per walletId
      // while the legacy global fetchTxByHash contract stays unchanged.
      const otherWallet = Model.Wallet.create({
        id: '456',
        name: 'other wallet',
        m: 1,
        n: 1,
        coin: 'btc',
        chain: 'btc',
        network: 'livenet',
        pubKey: '',
        singleAddress: false,
        derivationStrategy: 'BIP45',
        addressType: 'P2SH',
      });
      const otherCopayer = Model.Copayer.create({
        coin: 'btc',
        name: 'other copayer',
        xPubKey: 'other xPubKey',
        requestPubKey: 'other requestPubKey',
        signature: 'other signature',
      });
      otherWallet.addCopayer(otherCopayer);
      await util.promisify(storage.storeWalletAndUpdateCopayersLookup).call(storage, otherWallet);

      const otherTx = Model.TxProposal.create({
        walletId: '456',
        coin: 'btc',
        network: 'livenet',
        outputs: [{
          toAddress: '18PzpUFkFZE8zKWUPvfykkTxmB9oMR8qP7',
          amount: 999,
        }],
        feePerKb: 100e2,
        creatorId: otherWallet.copayers[0].id,
      });
      otherTx.status = 'pending';
      otherTx.txid = 'txid0';
      await util.promisify(storage.storeTx).call(storage, '456', otherTx);

      // Global lookup is unchanged: it still finds *a* proposal with this
      // txid (which one is not guaranteed with duplicates), proving the
      // existing internal-caller contract was not altered.
      const globalTx = await util.promisify(storage.fetchTxByHash).call(storage, 'txid0');
      should.exist(globalTx);
      globalTx.txid.should.equal('txid0');

      // The scoped method resolves the correct wallet's proposal regardless
      // of the duplicate.
      const txForWalletA = await util.promisify(storage.fetchTxByHashForWallet).call(storage, '123', 'txid0');
      should.exist(txForWalletA);
      txForWalletA.walletId.should.equal('123');
      txForWalletA.id.should.equal(proposals[0].id);

      const txForWalletB = await util.promisify(storage.fetchTxByHashForWallet).call(storage, '456', 'txid0');
      should.exist(txForWalletB);
      txForWalletB.walletId.should.equal('456');
      txForWalletB.id.should.equal(otherTx.id);

      // A wallet with no proposal for this txid gets nothing (not the other
      // wallet's data) -- proving the query is scoped, not just filtered
      // client-side.
      const otherWallet2 = Model.Wallet.create({
        id: '789',
        name: 'third wallet',
        m: 1,
        n: 1,
        coin: 'btc',
        chain: 'btc',
        network: 'livenet',
        pubKey: '',
        singleAddress: false,
        derivationStrategy: 'BIP45',
        addressType: 'P2SH',
      });
      const thirdCopayer = Model.Copayer.create({
        coin: 'btc',
        name: 'third copayer',
        xPubKey: 'third xPubKey',
        requestPubKey: 'third requestPubKey',
        signature: 'third signature',
      });
      otherWallet2.addCopayer(thirdCopayer);
      await util.promisify(storage.storeWalletAndUpdateCopayersLookup).call(storage, otherWallet2);
      const noTx = await util.promisify(storage.fetchTxByHashForWallet).call(storage, '789', 'txid0');
      should.not.exist(noTx);
    });

    it('should fetch all pending txs', function(done) {
      storage.fetchPendingTxs('123', function(err, txs) {
        should.not.exist(err);
        should.exist(txs);
        txs.length.should.equal(2);
        txs.sort((a, b) => a.amount - b.amount);
        txs[0].amount.should.equal(100);
        txs[1].amount.should.equal(102);
        done();
      });
    });
    it('should remove tx', function(done) {
      storage.removeTx('123', proposals[0].id, function(err) {
        should.not.exist(err);
        storage.fetchTx('123', proposals[0].id, function(err, tx) {
          should.not.exist(err);
          should.not.exist(tx);
          storage.fetchTxs('123', {}, function(err, txs) {
            should.not.exist(err);
            should.exist(txs);
            txs.length.should.equal(3);
            txs.some(tx => tx.id === proposals[0].id).should.be.false;
            done();
          });
        });
      });
    });
  });
  describe('History Cache v8', () => {
    it('should fail is TX does not have blochchain height', (done) => {
      const tipIndex = 80; // current cache tip
      const items = [{ txid: '1234' }]; // a single tx.
      const updateHeight = 1000;
      storage.storeTxHistoryCacheV8('xx', tipIndex, items, updateHeight, (err) => {
        err.toString().should.contain('missing blockheight');
        done();
      });
    });


    it('should store a single tx on the cache and update status correctly', (done) => {
      const tipIndex = 80; // current cache tip
      const items = [{ txid: '1234', blockheight: 800 }]; // a single tx.
      const updateHeight = 1000;
      storage.storeTxHistoryCacheV8('xx', tipIndex, items, updateHeight, (err) => {
        should.not.exist(err);
        storage.getTxHistoryCacheStatusV8('xx', (err, inCacheStatus) => {
          should.not.exist(err);
          inCacheStatus.tipIndex.should.equal(81);
          inCacheStatus.tipTxId.should.equal('1234');
          inCacheStatus.tipHeight.should.equal(800);
          inCacheStatus.updatedHeight.should.equal(1000);
          done();
        });
      });
    });


    it('should store a 5 txs on the cache and update status correctly', (done) => {
      const tipIndex = 80; // current cache tip
      const items = [
        { txid: '1234', blockheight: 803 },    // <=== Latests
        { txid: '1235', blockheight: 802 },
        { txid: '1236', blockheight: 801 },
        { txid: '1237', blockheight: 801 },
        { txid: '1238', blockheight: 800 },
      ];
      const updateHeight = 1000;
      storage.storeTxHistoryCacheV8('xx', tipIndex, items, updateHeight, (err) => {
        should.not.exist(err);
        storage.getTxHistoryCacheStatusV8('xx', (err, inCacheStatus) => {
          should.not.exist(err);
          inCacheStatus.tipIndex.should.equal(85);
          inCacheStatus.tipTxId.should.equal('1234');
          inCacheStatus.tipHeight.should.equal(803);
          inCacheStatus.updatedHeight.should.equal(1000);
          done();
        });
      });
    });

    it('should prevent to store txs on wrong order', (done) => {
      const tipIndex = 80; // current cache tip
      const items = [
        { txid: '1234', blockheight: 803 },    // <=== Latests
        { txid: '1235', blockheight: 802 },
        { txid: '1236', blockheight: 801 },
        { txid: '1237', blockheight: 801 },
        { txid: '1238', blockheight: 800 },
      ];
      const updateHeight = 1000;
      storage.storeTxHistoryCacheV8('xx', tipIndex, items.reverse(), updateHeight, (err) => {
        err.toString().should.contain('wrong order');
        done();
      });
    });

    it('should store a 100 txs on the cache and update status correctly', (done) => {
      const tipIndex = 80; // current cache tip
      const items = helpers.createTxsV8(101, 1000);

      // this is done by _normalizeV8TxHistory
      for (const x of items) {
        x.blockheight = x.height;
      }

      // remove unconfirmed
      items.shift();

      const updateHeight = 50000;
      storage.storeTxHistoryCacheV8('xx', tipIndex, items, updateHeight, (err) => {
        should.not.exist(err);
        storage.getTxHistoryCacheStatusV8('xx', (err, inCacheStatus) => {
          should.not.exist(err);
          inCacheStatus.tipIndex.should.equal(80 + 100);
          inCacheStatus.tipTxId.should.equal('txid1');
          inCacheStatus.tipHeight.should.equal(1000);
          inCacheStatus.updatedHeight.should.equal(updateHeight);
          done();
        });
      });
    });

    it('should store a 1tx on the cache and retreive them correctly', (done) => {
      const tipIndex = 80; // current cache tip
      const items = [{ txid: '1234', blockheight: 800, amount: 100 }]; // a single tx.
      const updateHeight = 1000;

      storage.storeTxHistoryCacheV8('xx', tipIndex, items, updateHeight, (err) => {
        should.not.exist(err);
        storage.getTxHistoryCacheV8('xx', 0, 5, (err, txs) => {
          should.not.exist(err);
          txs.length.should.equal(1);
          txs[0].blockheight.should.equal(800);
          done();
        });
      });
    });

    it('should clear all cache on deregistration', (done) => {
      const tipIndex = 80; // current cache tip
      const items = [{ txid: '1234', blockheight: 800, amount: 100 }]; // a single tx.
      const updateHeight = 1000;

      storage.storeTxHistoryCacheV8('xx', tipIndex, items, updateHeight, (err) => {
        should.not.exist(err);
        storage.deregisterWallet('xx', (err) => {
          should.not.exist(err);
          storage.getTxHistoryCacheV8('xx', 0, 5, (err, txs) => {
            should.not.exist(err);
            txs.length.should.equal(0);
            done();
          });
        });
      });
    });



    it('should store a 5 txs on the cache and retreive them correctly', (done) => {
      const tipIndex = 80; // current cache tip
      const items = [
        { txid: '1234', blockheight: 803 },    // <=== Latests
        { txid: '1235', blockheight: 802 },
        { txid: '1236', blockheight: 801 },
        { txid: '1237', blockheight: 800 },
        { txid: '1238', blockheight: 800 },
      ];
      const updateHeight = 1000;
      storage.storeTxHistoryCacheV8('xx', tipIndex, items, updateHeight, (err) => {
        should.not.exist(err);
        storage.getTxHistoryCacheV8('xx', 0, 5, (err, txs) => {
          should.not.exist(err);
          txs.length.should.equal(5);
          txs[0].blockheight.should.equal(803);
          txs[4].blockheight.should.equal(800);
          txs[4].txid.should.equal('1238'); // should preserve order
          done();
        });
      });
    });


    it('should store a 10 txs on the cache and retreive them correctly', (done) => {
      const tipIndex = 80; // current cache tip
      const items = [
        { txid: '1234', blockheight: 803 },    // <=== Latests
        { txid: '1235', blockheight: 802 },
        { txid: '1236', blockheight: 801 },
        { txid: '1237', blockheight: 800 },
        { txid: '1238', blockheight: 800 },
      ];
      let updateHeight = 1000;
      storage.storeTxHistoryCacheV8('xx', tipIndex, items, updateHeight, (err) => {
        should.not.exist(err);

        // time passes
        updateHeight = 2000;
        const items2 = [
          { txid: '124', blockheight: 1803 },    // <=== Latests
          { txid: '125', blockheight: 1802 },
          { txid: '126', blockheight: 1801 },
          { txid: '127', blockheight: 1800 },
          { txid: '128', blockheight: 1800 },
        ];

        storage.getTxHistoryCacheStatusV8('xx', (err, inCacheStatus) => {
          should.not.exist(err);
          inCacheStatus.tipIndex.should.equal(85);
          storage.storeTxHistoryCacheV8('xx', inCacheStatus.tipIndex, items2, updateHeight, (err) => {
            should.not.exist(err);

            storage.getTxHistoryCacheV8('xx', 0, 100, (err, txs) => {
              should.not.exist(err);
              txs.length.should.equal(10);
              txs[0].blockheight.should.equal(1803);
              txs[9].blockheight.should.equal(800);
              txs[9].txid.should.equal('1238'); // should preserve order
              done();
            });
          });
        });
      });
    });


  });

  describe('TSS signing sessions', function() {
    const id = 'session';
    const message = (round: number) => ({ round, partyId: 0, publicKey: 'key', broadcastMessages: [], p2pMessages: [] });

    it('should read and write only the given wallet\'s session when wallets share a session ID', async function() {
      for (const walletId of ['walletA', 'walletB']) {
        const doc = TssSigGenModel.create({ id, walletId, message: message(0), m: 1, copayerId: walletId, version: 1.1 });
        await storage.storeTssSigSession({ doc });
      }
      const sessionB = await storage.fetchTssSigSession({ walletId: 'walletB', id });
      sessionB!.walletId.should.equal('walletB');

      await storage.storeTssSigMessage({ walletId: 'walletA', id, message: message(1), __v: 0 });
      await storage.storeTssSignature({ walletId: 'walletA', id, signature: { r: 'r', s: 's', v: 0, pubKey: 'pubKey' } });
      (await storage.fetchTssSigSession({ walletId: 'walletA', id }))!.rounds.length.should.equal(2);
      (await storage.fetchTssSigSession({ walletId: 'walletB', id }))!.should.deep.equal(sessionB);

      await storage.removeTssSigSession({ walletId: 'walletA', id });
      should.not.exist(await storage.fetchTssSigSession({ walletId: 'walletA', id }));
      (await storage.fetchTssSigSession({ walletId: 'walletB', id }))!.should.deep.equal(sessionB);

      const err = await storage.storeTssSigMessage({ walletId: 'walletC', id, message: message(1), __v: 0 }).catch(e => e);
      err.message.should.match(/^MONGO_DOC_NOT_FOUND/);
      // Wallet B's session is the only one with this ID now, and it is unsigned, so a write by ID alone would sign it
      const result = await storage.storeTssSignature({ walletId: 'walletC', id, signature: { r: 'r', s: 's', v: 0, pubKey: 'pubKey' } });
      result.matchedCount.should.equal(0);
      result.modifiedCount.should.equal(0);
      (await storage.fetchTssSigSession({ walletId: 'walletB', id }))!.should.deep.equal(sessionB);
      should.not.exist(await storage.fetchTssSigSession({ walletId: 'walletC', id }));
    });
  });

  describe('Onramp webhook events', function() {
    function webhookEvent(updatedAt: string) {
      return {
        partner: 'moonpay',
        externalId: 'tx1',
        status: 'pending',
        eventName: 'transaction_updated',
        updatedAt,
        deliveryVersion: updatedAt,
        rawPayload: {},
        receivedAt: Date.now(),
        env: 'production'
      };
    }

    it('should store a delivery once and report its retry as a duplicate', async function() {
      const first = await storage.storeOnrampWebhookEvent({ event: webhookEvent('2024-01-01T00:05:00.000Z') });
      first.inserted.should.equal(true);
      first.isStale.should.equal(false);

      const retry = await storage.storeOnrampWebhookEvent({ event: webhookEvent('2024-01-01T00:05:00.000Z') });
      retry.inserted.should.equal(false);
    });

    it('should report a delivery older than a stored one as stale', async function() {
      await storage.storeOnrampWebhookEvent({ event: webhookEvent('2024-01-01T00:10:00.000Z') });

      const older = await storage.storeOnrampWebhookEvent({ event: webhookEvent('2024-01-01T00:05:00.000Z') });
      older.inserted.should.equal(true);
      older.isStale.should.equal(true);
    });

    it('should not store a delivery whose stale check failed, so its retry is processed', async function() {
      const collection = storage.db.collection('onramp_webhook_events');
      sinon.stub(collection, 'findOne').rejects(new Error('connection lost'));
      const dbCollection = sinon.stub(storage.db, 'collection').returns(collection);
      try {
        await storage.storeOnrampWebhookEvent({ event: webhookEvent('2024-01-01T00:05:00.000Z') });
        should.fail('should have thrown');
      } catch (err) {
        err.message.should.equal('connection lost');
      } finally {
        dbCollection.restore();
      }

      const retry = await storage.storeOnrampWebhookEvent({ event: webhookEvent('2024-01-01T00:05:00.000Z') });
      retry.inserted.should.equal(true);
      retry.isStale.should.equal(false);
    });
  });
});
