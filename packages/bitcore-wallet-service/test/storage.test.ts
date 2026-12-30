'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import mongodb from 'mongodb';
import sinon from 'sinon';
import util from 'util';
import { EventEmitter } from 'events';
import { Common } from '../src/lib/common';
import { Storage } from '../src/lib/storage';
import * as Model from '../src/lib/model';
import config from './test-config';
import helpers from './integration/helpers';

const should = chai.should();
const { Defaults } = Common;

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

  describe('Wallet address check', function() {
    it('should reject when the address cursor fails', async function() {
      // a cursor stand-in: find() and project() return it, and it emits like the driver's cursor
      const cursor = Object.assign(new EventEmitter(), { project: () => cursor });
      const collection = sinon.stub(storage.db, 'collection').returns({ find: () => cursor } as any);
      try {
        const check = storage.walletCheck({ walletId: 'w1' });
        cursor.emit('error', new Error('cursor killed'));
        let error;
        await check.catch(e => { error = e; });
        should.exist(error);
        error.message.should.equal('cursor killed');
      } finally {
        collection.restore();
      }
    });

    it('should read a wallet\'s address count', async function() {
      await storage.db.collection('wallets').insertOne({ id: 'w1', addressManager: { receiveAddressIndex: 3, changeAddressIndex: 2 } });
      (await storage.fetchWalletAddressCount('w1'))!.should.equal(5);
      // a wallet without an address manager has no count
      should.not.exist(await storage.fetchWalletAddressCount('w2'));
    });

    it('should tell whether any of the wallet\'s addresses is not sent yet', async function() {
      await storage.db.collection('addresses').insertMany([
        { walletId: 'w1', address: 'a1', coin: 'btc', beRegistered: true },
        { walletId: 'w2', address: 'a2', coin: 'btc', beRegistered: null }
      ]);
      (await storage.hasUnsyncedAddresses('w1')).should.equal(false);
      (await storage.hasUnsyncedAddresses('w2')).should.equal(true);
    });

    it('should clear a wallet\'s registration and cache, but not its addresses\' registration', async function() {
      await storage.db.collection('wallets').insertOne({ id: 'w1', beRegistered: true });
      await storage.db.collection('addresses').insertOne({ walletId: 'w1', address: 'a1', coin: 'btc', beRegistered: true });
      await util.promisify(storage.setWalletAddressChecked).call(storage, 'w1', 1, 0);
      await util.promisify(storage.clearWalletRegistration).call(storage, 'w1');
      should.not.exist((await storage.db.collection('wallets').findOne({ id: 'w1' }))!.beRegistered);
      (await storage.db.collection('addresses').findOne({ walletId: 'w1' }))!.beRegistered.should.equal(true);
      should.not.exist(await util.promisify(storage.getWalletAddressChecked).call(storage, 'w1'));
    });

    it('should pass on an error clearing a wallet\'s registration', async function() {
      const stub = sinon.stub(storage.db, 'collection').returns({ updateOne: (q, u, o, cb) => cb(new Error('write failed')) } as any);
      try {
        let error;
        await util.promisify(storage.clearWalletRegistration).call(storage, 'w1').catch(e => { error = e; });
        should.exist(error);
        error.message.should.equal('write failed');
      } finally {
        stub.restore();
      }
    });

    it('should set the next check without changing the checked count', async function() {
      const getChecked = () => util.promisify(storage.getWalletAddressChecked).call(storage, 'w1');
      await util.promisify(storage.setWalletNextCheck).call(storage, 'w1', 5);
      const nextOnly = await getChecked();
      should.not.exist(nextOnly.totalAddresses);
      nextOnly.nextCheckOn.should.equal(5);

      await util.promisify(storage.setWalletAddressChecked).call(storage, 'w1', 7, 6);
      (await getChecked()).should.deep.equal({ totalAddresses: 7, nextCheckOn: 6 });
      await util.promisify(storage.setWalletNextCheck).call(storage, 'w1', 8);
      (await getChecked()).should.deep.equal({ totalAddresses: 7, nextCheckOn: 8 });
    });

    it('should keep the mark of an unfinished resync when the cache is cleared and the wallet is stored', async function() {
      await storage.setWalletResyncPending('w1', 'first', 1, null);
      await storage.setWalletResyncPending('w1', 'second', 2, { owner: 'first', retryOn: 1 });
      await util.promisify(storage.clearWalletCache).call(storage, 'w1');
      await util.promisify(storage.deregisterWallet).call(storage, 'w1');
      await util.promisify(storage.storeWallet).call(storage, { id: 'w1', toObject: () => ({ id: 'w1' }) });
      (await storage.getWalletResyncPending('w1'))!.should.deep.equal({ owner: 'second', retryOn: 2 });
      should.not.exist(await storage.getWalletResyncPending('w2'));
    });

    it('should only let the last resync change or remove the mark', async function() {
      await storage.setWalletResyncPending('w1', 'first', 1, null);
      await storage.setWalletResyncPending('w1', 'second', 2, { owner: 'first', retryOn: 1 });
      await storage.setWalletResyncPending('w2', 'second', 2, null);
      await storage.setWalletResyncRetry('w1', 'first', 3);
      await storage.clearWalletResyncPending('w1', 'first');
      (await storage.getWalletResyncPending('w1'))!.should.deep.equal({ owner: 'second', retryOn: 2 });

      await storage.setWalletResyncRetry('w1', 'second', 4);
      (await storage.getWalletResyncPending('w1'))!.should.deep.equal({ owner: 'second', retryOn: 4 });
      await storage.clearWalletResyncPending('w1', 'second');
      should.not.exist(await storage.getWalletResyncPending('w1'));
      await storage.setWalletResyncRetry('w1', 'second', 5); // does not bring it back
      should.not.exist(await storage.getWalletResyncPending('w1'));
      (await storage.getWalletResyncPending('w2'))!.should.deep.equal({ owner: 'second', retryOn: 2 });
    });

    it('should only mark a resync if the mark is still the previous one', async function() {
      const read = () => storage.getWalletResyncPending('w1');
      (await storage.setWalletResyncPending('w1', 'late', 9, { owner: 'first', retryOn: 1 })).should.equal(false); // removed
      should.not.exist(await read());

      (await storage.setWalletResyncPending('w1', 'first', 1, null)).should.equal(true);
      for (const previous of [null, { owner: 'other', retryOn: 1 }, { owner: 'first', retryOn: 2 }]) {
        (await storage.setWalletResyncPending('w1', 'late', 9, previous)).should.equal(false);
        (await read())!.should.deep.equal({ owner: 'first', retryOn: 1 });
      }
      (await storage.setWalletResyncPending('w1', 'second', 2, await read())).should.equal(true);
      (await read())!.should.deep.equal({ owner: 'second', retryOn: 2 });
    });

    it('should tell a mark inserted at the same time from an error', async function() {
      const mark = async error => {
        const stub = sinon.stub(storage.db, 'collection').returns({ updateOne: () => Promise.reject(error) } as any);
        try {
          return await storage.setWalletResyncPending('w1', 'first', 1, null);
        } catch (err) {
          return err;
        } finally {
          stub.restore();
        }
      };
      (await mark(Object.assign(new Error('duplicate key'), { code: 11000 }))).should.equal(false);
      (await mark(new Error('write failed'))).message.should.equal('write failed');
    });

    it('should remove the mark of an unfinished resync with the wallet', async function() {
      await storage.setWalletResyncPending('w1', 'first', 1, null);
      await util.promisify(storage.removeWallet).call(storage, 'w1');
      should.not.exist(await storage.getWalletResyncPending('w1'));
    });

    it('should mark addresses as registered in batches', async function() {
      const size = Defaults.MARK_SYNCED_ADDRESSES_BATCH_SIZE;
      const ids = Array.from({ length: 2 * size + 1 }, () => new mongodb.ObjectID());
      const batches: mongodb.ObjectID[][] = [];
      let failOn = 2;
      const collection = sinon.stub(storage.db, 'collection').returns({
        updateMany: (query, update, opts, cb) => {
          Object.keys(query).should.deep.equal(['_id']); // reads only the batch
          batches.push(query._id.$in);
          cb(batches.length === failOn ? new Error('write failed') : null);
        }
      } as any);
      const mark = () => util.promisify(storage.markSyncedAddresses).call(storage, ids);
      try {
        // stops at a batch that fails
        let error;
        await mark().catch(e => { error = e; });
        error.message.should.equal('write failed');
        batches.length.should.equal(2);

        failOn = 0;
        batches.length = 0;
        await mark();
        batches.map(b => b.length).should.deep.equal([size, size, 1]);
        batches.flat().should.deep.equal(ids);
      } finally {
        collection.restore();
      }
    });

    it('should mark only the given addresses as registered', async function() {
      const addresses = storage.db.collection('addresses');
      const { insertedIds } = await addresses.insertMany([
        { walletId: 'w1', address: 'a1', coin: 'btc', beRegistered: null },
        { walletId: 'w2', address: 'a1', coin: 'bch', beRegistered: null }
      ]);
      await util.promisify(storage.markSyncedAddresses).call(storage, [insertedIds[0]]);
      (await addresses.findOne({ walletId: 'w1' }))!.beRegistered.should.equal(true);
      should.not.exist((await addresses.findOne({ walletId: 'w2' }))!.beRegistered);
      await util.promisify(storage.markSyncedAddresses).call(storage, []);
    });

    it('should read the addresses to sync with their _id', async function() {
      await storage.db.collection('addresses').insertMany([
        { walletId: 'w1', address: 'a1', coin: 'btc', beRegistered: true },
        { walletId: 'w1', address: 'a2', coin: 'btc', beRegistered: null },
        { walletId: 'w2', address: 'a3', coin: 'btc', beRegistered: null }
      ]);
      const all = await util.promisify(storage.fetchAddressesToSync).call(storage, 'w1');
      all.map(a => a.address).should.have.members(['a1', 'a2']);
      all.every(a => !!a._id).should.equal(true);
      const unsynced = await util.promisify(storage.fetchUnsyncAddresses).call(storage, 'w1');
      unsynced.map(a => a.address).should.deep.equal(['a2']);
      should.exist(unsynced[0]._id);
    });

    it('should index the unfinished resyncs by wallet', function() {
      const indexes: any[] = [];
      const db = { collection: name => ({ createIndex: (keys, opts) => { indexes.push({ name, keys, opts }); return Promise.resolve(); } }) };
      Storage.createIndexes(db);
      indexes.filter(x => x.name === 'wallet_resyncs')
        .should.deep.equal([{ name: 'wallet_resyncs', keys: { walletId: 1 }, opts: { unique: true } }]);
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
