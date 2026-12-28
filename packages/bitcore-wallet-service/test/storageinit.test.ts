import { expect } from 'chai';
import * as mongodb from 'mongodb';
import sinon from 'sinon';
import logger from '../src/lib/logger';
import { Storage } from '../src/lib/storage';
import config from './test-config';

describe('Storage initialization', function() {
  const sandbox = sinon.createSandbox();

  // Lets every pending promise reaction and process.nextTick callback run.
  const flush = () => new Promise(resolve => setImmediate(resolve));

  function fakeMongo() {
    const calls: Array<{ collection: string; keys: any; resolve: (v?) => void; reject: (e) => void }> = [];
    const failures: { [collection: string]: () => never } = {};
    const db = {
      collection: name => ({
        createIndex: keys => {
          if (failures[name]) failures[name]();
          return new Promise((resolve, reject) => calls.push({ collection: name, keys, resolve, reject }));
        }
      })
    };
    const client = { db: sinon.stub().returns(db), close: sinon.stub().yields() };
    const connect = sandbox.stub(mongodb.MongoClient, 'connect').yields(null, client);
    return { db, client, calls, failures, connect };
  }

  function connect(storage: Storage) {
    const cb = sinon.spy();
    storage.connect({ mongoDb: { uri: 'mongodb://fake', dbname: 'bws_test' } }, cb);
    return cb;
  }

  beforeEach(function() {
    sandbox.stub(logger, 'info');
    sandbox.stub(logger, 'error');
  });

  afterEach(function() {
    sandbox.restore();
  });

  it('should not report success while any index is still being created', async function() {
    const { db, client, calls } = fakeMongo();
    const storage = new Storage();
    const cb = connect(storage);
    await flush();
    expect(calls.length).to.be.greaterThan(1);

    // Resolve all promises but one, then ensure cb hasn't been called and db hasn't been assigned to Storage instance
    for (const call of calls.slice(1)) call.resolve();
    await flush();
    expect(cb.called).to.equal(false);
    expect(storage.db).to.equal(undefined);

    // Resolve final promise & what should follow after
    calls[0].resolve();
    await flush();
    expect(cb.calledOnceWithExactly()).to.equal(true);
    expect(storage.db).to.equal(db);
    expect(storage.client).to.equal(client);
    expect(client.close.called).to.equal(false);
  });

  it('should start every index before waiting on any of them', async function() {
    const { calls } = fakeMongo();
    const cb = connect(new Storage());
    const started = calls.length;
    // All indexes are started concurrently
    expect(started).to.be.greaterThan(1);

    for (const call of calls) call.resolve();
    await flush();
    expect(cb.calledOnceWithExactly()).to.equal(true);
    expect(calls.length).to.equal(started);
  });

  it('should fail, after the other indexes settle, when an index is rejected', async function() {
    const { client, calls, connect: mongoConnect } = fakeMongo();
    const storage = new Storage();
    const cb = connect(storage);
    const failure = new Error('index conflict');

    calls[0].reject(failure);
    await flush();
    // Closing now would cut off index builds that are still running.
    expect(cb.called).to.equal(false);
    expect(client.close.called).to.equal(false);

    for (const call of calls.slice(1)) call.resolve();
    await flush();
    expect(cb.calledOnceWithExactly(failure)).to.equal(true);
    expect(client.close.calledOnce).to.equal(true);
    expect(storage.db).to.equal(undefined);
    expect(storage.client).to.equal(undefined);

    // The `if (this.db)` guard must not treat the failed attempt as connected.
    connect(storage);
    expect(mongoConnect.calledTwice).to.equal(true);
  });

  it('should fail when an index throws synchronously, without abandoning the rest', async function() {
    const { client, calls, failures } = fakeMongo();
    const failure = new Error('sync failure');
    failures[Storage.collections.ADVERTISEMENTS] = () => { throw failure; };
    const storage = new Storage();
    const cb = connect(storage);
    await flush();
    const started = calls.map(call => call.collection);
    expect(started).not.to.include(Storage.collections.ADVERTISEMENTS);
    // As of 28 Dec '26, createIndex calls for WALLETS & ONRAMP_WEBHOOK_EVENTS bookend the manufactured failing createIndex for ADVERTISEMENTS
    expect(started).to.include(Storage.collections.WALLETS).and.include(Storage.collections.ONRAMP_WEBHOOK_EVENTS);
    expect(cb.called).to.equal(false);

    for (const call of calls) call.resolve();
    await flush();
    expect(cb.calledOnceWithExactly(failure)).to.equal(true);
    expect(client.close.calledOnce).to.equal(true);
    expect(storage.db).to.equal(undefined);
  });

  it('should report every failure when several indexes are rejected', async function() {
    const { calls } = fakeMongo();
    const cb = connect(new Storage());
    const first = new Error('first');
    const second = new Error('second');
    calls[0].reject(first);
    calls[1].reject(second);
    for (const call of calls.slice(2)) call.resolve();
    await flush();
    expect(cb.calledOnce).to.equal(true);
    const err = cb.firstCall.args[0];
    expect(err).to.be.instanceOf(AggregateError);
    expect(err.errors).to.deep.equal([first, second]);
  });

  it('should report the index failure, not a failure to close the connection', async function() {
    const { client, calls } = fakeMongo();
    client.close.yields(new Error('close failure'));
    const storage = new Storage();
    const cb = connect(storage);
    const failure = new Error('index failure');
    calls[0].reject(failure);
    for (const call of calls.slice(1)) call.resolve();
    await flush();
    expect(cb.calledOnceWithExactly(failure)).to.equal(true);
    expect(storage.db).to.equal(undefined);
  });

  it('should keep using an injected db without connecting or creating indexes', function() {
    const { connect: mongoConnect } = fakeMongo();
    const db = {} as any;
    const storage = new Storage({ db });
    const cb = connect(storage);
    expect(cb.calledOnceWithExactly()).to.equal(true);
    expect(mongoConnect.called).to.equal(false);
    expect(storage.db).to.equal(db);
  });

  it('should reject when given a db that is not ready', async function() {
    let err;
    // Ensure bypassing connection fails by directly calling Storage.createdIndexes() instead of Storage.connect()
    await Storage.createIndexes({} as any).catch(e => { err = e; });
    expect(err).to.be.instanceOf(Error);
    expect(err.message).to.include('DB not ready');
  });

  describe('against MongoDB', function() {
    let client: mongodb.MongoClient;
    let db: mongodb.Db;

    before(async function() {
      client = await mongodb.MongoClient.connect(config.mongoDb.uri, { useUnifiedTopology: true });
      db = client.db(config.mongoDb.dbname);
    });

    beforeEach(async function() {
      await db.dropDatabase();
    });

    after(async function() {
      await client.close();
    });

    it('should have created the indexes by the time it resolves, and again when they exist', async function() {
      await Storage.createIndexes(db);
      const tssSign = await db.collection(Storage.collections.TSS_SIGN).indexes();
      expect(tssSign.some(i => i.name === 'id_1' && i.unique)).to.equal(true);
      const onramp = await db.collection(Storage.collections.ONRAMP_WEBHOOK_EVENTS).indexes();
      expect(onramp.some(i => i.name === 'expiresAt_1' && i.expireAfterSeconds === 0)).to.equal(true);

      await Storage.createIndexes(db);
    });

    it('should reject when an existing index conflicts', async function() {
      await db.collection(Storage.collections.TSS_SIGN).createIndex({ id: 1 });
      let err;
      await Storage.createIndexes(db).catch(e => { err = e; });
      expect(err).to.be.instanceOf(mongodb.MongoError);
      expect(err.codeName).to.be.oneOf([
        'IndexOptionsConflict', // expected error on MongoDB 3.6.23
        'IndexKeySpecsConflict' // expected error on MongoDB 7.0.31
      ]);
    });

    it('should connect once the indexes exist', function(done) {
      const storage = new Storage();
      storage.connect({ mongoDb: { ...config.mongoDb } }, async err => {
        try {
          expect(err).to.equal(undefined);
          const wallets = await storage.db.collection(Storage.collections.WALLETS).indexes();
          expect(wallets.some(i => i.name === 'id_1')).to.equal(true);
          storage.disconnect(done);
        } catch (e) {
          done(e);
        }
      });
    });
  });
});
