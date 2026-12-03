import { expect } from 'chai';
import { WalletStatsLockStorage } from '../../../src/models/walletStatsLock';
import { intAfterHelper, intBeforeHelper } from '../../helpers/integration';

describe('WalletStatsLock Model', function() {
  // eslint-disable-next-line @typescript-eslint/no-this-alias
  const suite = this;
  this.timeout(30000);
  before(async () => {
    await intBeforeHelper();
    await WalletStatsLockStorage.onConnect(); // make sure the unique index exists before relying on it
  });
  after(async () => intAfterHelper(suite));
  beforeEach(async () => {
    await WalletStatsLockStorage.collection.deleteMany({});
  });

  const key = { chain: 'BTC', network: 'regtest', date: '2026-08-03' };
  const now = new Date('2026-08-05T12:00:00Z');
  const ttlMs = 60000;
  const later = (ms: number) => new Date(now.getTime() + ms);

  it('lets only one run hold a live lock', async () => {
    expect(await WalletStatsLockStorage.acquire({ ...key, owner: 'a', now, ttlMs })).to.equal(true);
    expect(await WalletStatsLockStorage.acquire({ ...key, owner: 'b', now: later(1000), ttlMs })).to.equal(false);
    expect(await WalletStatsLockStorage.collection.countDocuments(key)).to.equal(1);
  });

  it('gives exactly one winner when runs race for a free lock', async () => {
    const results = await Promise.all(
      ['a', 'b', 'c', 'd', 'e'].map(owner => WalletStatsLockStorage.acquire({ ...key, owner, now, ttlMs }))
    );
    expect(results.filter(Boolean).length).to.equal(1);
  });

  it('hands an expired lock to the next run, after which the old holder cannot renew it', async () => {
    await WalletStatsLockStorage.acquire({ ...key, owner: 'a', now, ttlMs });
    expect(await WalletStatsLockStorage.acquire({ ...key, owner: 'b', now: later(ttlMs + 1), ttlMs })).to.equal(true);
    expect(await WalletStatsLockStorage.renew({ ...key, owner: 'a', now: later(ttlMs + 2), ttlMs })).to.equal(false);
    expect(await WalletStatsLockStorage.renew({ ...key, owner: 'b', now: later(ttlMs + 2), ttlMs })).to.equal(true);
  });

  it('keeps a renewed lock from being taken', async () => {
    await WalletStatsLockStorage.acquire({ ...key, owner: 'a', now, ttlMs });
    await WalletStatsLockStorage.renew({ ...key, owner: 'a', now: later(ttlMs - 1000), ttlMs });
    expect(await WalletStatsLockStorage.acquire({ ...key, owner: 'b', now: later(ttlMs + 1), ttlMs })).to.equal(false);
  });

  it('releases only the holder\'s lock, freeing the date', async () => {
    await WalletStatsLockStorage.acquire({ ...key, owner: 'a', now, ttlMs });
    await WalletStatsLockStorage.release({ ...key, owner: 'b' });
    expect(await WalletStatsLockStorage.acquire({ ...key, owner: 'b', now, ttlMs })).to.equal(false);
    await WalletStatsLockStorage.release({ ...key, owner: 'a' });
    expect(await WalletStatsLockStorage.acquire({ ...key, owner: 'b', now, ttlMs })).to.equal(true);
  });

  it('locks each date separately', async () => {
    expect(await WalletStatsLockStorage.acquire({ ...key, owner: 'a', now, ttlMs })).to.equal(true);
    expect(await WalletStatsLockStorage.acquire({ ...key, date: '2026-08-10', owner: 'b', now, ttlMs })).to.equal(true);
  });
});
