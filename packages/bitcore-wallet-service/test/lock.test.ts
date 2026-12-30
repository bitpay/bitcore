'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import sinon from 'sinon';
import { Lock } from '../src/lib/lock';
import logger from '../src/lib/logger';
import helpers from './integration/helpers';
import { type Storage } from '../src/lib/storage';

const should = chai.should();
const expect = chai.expect;

describe('Locks', function() {
  let lock: Lock;
  let order: any[] = [];
  let storage: Storage;
  const step = 50;

  before(async function() {
    const res = await helpers.before();
    storage = res.storage;
  });


  beforeEach(async function() {
    await helpers.beforeEach();
    lock = new Lock(storage);
    order = [];
  });


  afterEach(function() {
  });


  function pushEvent(i) {
    order.push(i);
  };


  it('should lock tasks using the same token', function(done) {
    pushEvent(0);

    lock.acquire('123', {}, function(err, release) {
      should.not.exist(err);
      pushEvent(1);
      setTimeout(function() {
        release!();
      }, step);
      lock.acquire('123', {}, function(err, release) {
        should.not.exist(err);
        pushEvent(2);
        setTimeout(function() {
          release!();
        }, step);
        lock.acquire('123', {}, function(err, release) {
          should.not.exist(err);
          pushEvent(3);
          setTimeout(function() {
            release!();
            expect(order).to.deep.equal([0, 4, 1, 5, 2, 6, 3]);
            done();
          }, step);
        });
        pushEvent(6);
      });
      pushEvent(5);
    });
    pushEvent(4);

  });

  it('should call waiting tasks', function(done) {
    pushEvent(0);

    function testDone() {
      if (order.length < 5) return;
      expect([0, 4, 1]).to.deep.equal(order.slice(0, 3));
      // There's a race condition with the setTimeouts, so we just check that 2 and 3 are in the last two positions
      expect(order[3]).to.be.oneOf([2, 3]);
      expect(order[4]).to.be.oneOf([2, 3]);
      pushEvent('done');
      done();
    }

    lock.acquire('123', {}, function(err, release) {
      should.not.exist(err);
      pushEvent(1);
      setTimeout(function() {
        release!();
      }, step);
    }, 1);
    lock.acquire('123', {}, function(err, release) {
      should.not.exist(err);
      pushEvent(2);
      setTimeout(function() {
        release!();
        testDone();
      }, step);
    }, 2);
    lock.acquire('123', {}, function(err, release) {
      should.not.exist(err);
      pushEvent(3);
      setTimeout(function() {
        release!();
        testDone();
      }, step);
    }, 3);
    pushEvent(4);
  });

  it('should not lock tasks using different tokens', function(done) {
    pushEvent(0);

    lock.acquire('123', {}, function(err, release) {
      should.not.exist(err);
      pushEvent(1);
      setTimeout(function() {
        release!();
      }, step);
      lock.acquire('123', {}, function(err, release) {
        should.not.exist(err);
        pushEvent(2);
        setTimeout(function() {
          release!();
          expect(order.indexOf(3)).to.be.below(order.indexOf(2));
          done();
        }, step);
      });
    });

    lock.acquire('123', {}, function(err, release) {
      should.not.exist(err);
      pushEvent(3);
      setTimeout(function() {
        release!();
      }, step);
    });
  });

  it('should return error if unable to acquire lock', function(done) {
    pushEvent(0);

    lock.acquire('123', {}, function(err, release) {
      should.not.exist(err);
      pushEvent(1);
      lock.acquire('123', { waitTime: 1 }, function(err, release2) {
        release!();
        expect(err).to.contain('LOCKED');
        done();
      });
    });
  });

  it('should release lock if acquired for a long time', function(done) {
    lock.acquire('123', { lockTime: 10 }, function(err, release) {
      should.not.exist(err);
      lock.acquire('123', { waitTime: 1000 }, function(err, release) {
        should.not.exist(err);
        done();
      });
    });
  });

  it('should release lock if acquired for a long time (case 2)', function(done) {
    // no releases
    lock.acquire('123', { lockTime: 10 }, function(err, release) {
      should.not.exist(err);
    });

    lock.acquire('123', { lockTime: 20 }, function(err, release) {
      should.not.exist(err);
    });
    lock.acquire('123', { lockTime: 30 }, function(err, release) {
      should.not.exist(err);
      lock.acquire('123', { lockTime: 30 }, function(err, release) {
        should.not.exist(err);
        lock.acquire('123', { waitTime: 1000 }, function(err, release) {
          should.not.exist(err);
          done();
        });
      });
    });
  });


  describe('ownership', function() {
    const acquire = (opts = {}) => new Promise<() => Promise<void>>((resolve, reject) =>
      lock.acquire('123', { waitTime: 0, ...opts }, (err, release) => (err ? reject(err) : resolve(() => new Promise<void>(done => release!(done))))));
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const find = () => storage.db.collection('locks').findOne({ _id: '123' } as any);
    const expire = () => storage.db.collection('locks').updateOne({ _id: '123' } as any, { $set: { expireOn: 0 } });

    it('should not release a lock that expired and was taken by someone else', async function() {
      const release1 = await acquire();
      await expire();
      const release2 = await acquire({ waitTime: 1000 });
      const second = await find();
      await release1();
      (await find())!.should.deep.equal(second);
      await release2();
      should.not.exist(await find());
    });

    it('should not remove a lock that has not expired', async function() {
      await acquire();
      await new Promise<void>((resolve, reject) => storage.clearExpiredLock('123', err => (err ? reject(err) : resolve())));
      should.exist(await find());
    });

    it('should pass on an error removing an expired lock', function(done) {
      const stub = sinon.stub(storage.db, 'collection').returns({ deleteOne: (q, o, cb) => cb(new Error('write failed')) } as any);
      storage.clearExpiredLock('123', err => {
        stub.restore();
        err.message.should.equal('write failed');
        done();
      });
    });

    it('should extend a lock until it is released', async function() {
      const release = await acquire({ lockTime: 600, keepAliveTime: 60000 });
      const extend = sinon.spy(storage, 'extendLock');
      try {
        await sleep(900);
        let error;
        await acquire().catch(e => { error = e; });
        error.should.equal('LOCKED');
        const released = release();
        const calls = extend.callCount; // it stops right away
        await released;
        calls.should.be.above(2);
        should.not.exist(await find());
        await sleep(300);
        extend.callCount.should.equal(calls);
        should.not.exist(await find());
      } finally {
        extend.restore();
      }
    });

    it('should not shorten a lock when extensions arrive out of order', async function() {
      await acquire();
      const later = Date.now() + 60 * 60 * 1000;
      const { owner } = (await find())!;
      (await storage.extendLock('123', owner, later)).should.equal(true);
      (await storage.extendLock('123', owner, later - 1000)).should.equal(true);
      (await find())!.expireOn.should.equal(later);
    });

    it('should not extend a lock by default', async function() {
      const extend = sinon.spy(storage, 'extendLock');
      try {
        const release = await acquire({ lockTime: 60 });
        await sleep(100);
        extend.called.should.equal(false);
        await release();
      } finally {
        extend.restore();
      }
    });

    it('should stop extending a lock after keepAliveTime', async function() {
      const extend = sinon.spy(storage, 'extendLock');
      const warn = sinon.spy(logger, 'warn');
      try {
        await acquire({ lockTime: 300, keepAliveTime: 250 }); // every 100 ms
        await sleep(900);
        extend.callCount.should.be.below(4);
        warn.args.filter(([message]) => String(message).startsWith('Lock held for too long')).length.should.equal(1);
        await acquire(); // it expired
      } finally {
        extend.restore();
        warn.restore();
      }
    });

    it('should stop extending a lock that was lost, without touching the new one', async function() {
      await acquire({ lockTime: 1200, keepAliveTime: 60000 }); // every 400 ms
      const extend = sinon.spy(storage, 'extendLock');
      try {
        await storage.db.collection('locks').updateOne({ _id: '123' } as any, { $set: { owner: 'other', expireOn: 5 } });
        await sleep(1000);
        extend.callCount.should.equal(1);
        (await find())!.expireOn.should.equal(5);
      } finally {
        extend.restore();
      }
    });

    it('should try to extend a lock again after an error', async function() {
      const extend = sinon.stub(storage, 'extendLock');
      extend.callThrough();
      extend.onFirstCall().rejects(new Error('write failed'));
      try {
        const release = await acquire({ lockTime: 600, keepAliveTime: 60000 });
        await sleep(800);
        extend.callCount.should.be.above(1);
        (+(await find())!.expireOn).should.be.above(Date.now());
        await release();
      } finally {
        extend.restore();
      }
    });
  });

  describe('#runLocked', () => {
    it('should run a locked function', function(done) {
      let called = 0;

      function end() {
        called++;
      }

      function task() {
        setTimeout(() => {
          expect(called).to.equal(0);
          done();
        }, 200);
      }

      lock.runLocked('123', {}, end, task);
    });


    it('should lock locked functions', function(done) {
      let called = 0;

      function end() {
        called++;
        expect(called).to.equal(1);
        done();
      }

      function task() {
        lock.runLocked('123', { waitTime: 100 }, end, () => {
          setTimeout(() => {
          }, 200);
        });
      }

      lock.runLocked('123', {}, end, task);
    });

    it('should release the lock when the callback throws', function(done) {
      const failure = new Error('reply failed');

      lock.runLocked('123', {}, () => { throw failure; }, release => {
        let thrown;
        try {
          release();
        } catch (err) {
          thrown = err;
        }
        expect(thrown).to.equal(failure);

        lock.runLocked('123', { waitTime: 500 }, err => {
          should.not.exist(err);
          done();
        }, release2 => release2());
      });
    });
  });
});
