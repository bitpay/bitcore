import { expect } from 'chai';
import * as sinon from 'sinon';
import { WalletStatsLockStorage } from '../../../src/models/walletStatsLock';

describe('WalletStatsLock Model', function() {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  const key = { chain: 'BTC', network: 'mainnet', date: '2026-08-03', owner: 'run-a' };
  const now = new Date('2026-08-05T12:00:00Z');
  const stubCollection = (collection: any) => sandbox.stub(WalletStatsLockStorage, 'collection').get(() => collection);

  it('takes a free or expired lock with one upsert that only matches an expired one', async () => {
    const updateOne = sandbox.stub().resolves({ matchedCount: 0, upsertedCount: 1 });
    stubCollection({ updateOne });
    expect(await WalletStatsLockStorage.acquire({ ...key, now, ttlMs: 60000 })).to.equal(true);
    const [filter, update, options] = updateOne.firstCall.args;
    expect(filter).to.deep.equal({ chain: 'BTC', network: 'mainnet', date: '2026-08-03', expiresAt: { $lte: now } });
    expect(update.$set).to.deep.equal({ owner: 'run-a', expiresAt: new Date(now.getTime() + 60000) });
    expect(options).to.deep.equal({ upsert: true });
  });

  it('reports a lock held by another run as not acquired', async () => {
    // A live lock does not match the filter, so the upsert inserts and the unique index refuses it.
    stubCollection({ updateOne: sandbox.stub().rejects(Object.assign(new Error('E11000 duplicate key'), { code: 11000 })) });
    expect(await WalletStatsLockStorage.acquire({ ...key, now, ttlMs: 60000 })).to.equal(false);
  });

  it('passes other database errors through', async () => {
    stubCollection({ updateOne: sandbox.stub().rejects(new Error('connection lost')) });
    let caught: any;
    await WalletStatsLockStorage.acquire({ ...key, now, ttlMs: 60000 }).catch(err => (caught = err));
    expect(caught?.message).to.equal('connection lost');
  });

  it('renews only while this run still owns the lock', async () => {
    const updateOne = sandbox.stub();
    updateOne.onFirstCall().resolves({ matchedCount: 1 });
    updateOne.onSecondCall().resolves({ matchedCount: 0 });
    stubCollection({ updateOne });
    expect(await WalletStatsLockStorage.renew({ ...key, now, ttlMs: 60000 })).to.equal(true);
    expect(await WalletStatsLockStorage.renew({ ...key, now, ttlMs: 60000 })).to.equal(false);
    expect(updateOne.firstCall.args[0]).to.deep.equal(key);
  });

  it('releases only its own lock', async () => {
    const deleteOne = sandbox.stub().resolves();
    stubCollection({ deleteOne });
    await WalletStatsLockStorage.release(key);
    expect(deleteOne.calledOnceWith(key)).to.equal(true);
  });
});
