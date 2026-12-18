import { StorageService } from '../services/storage';
import { BaseModel } from './base';

// One per chain, network and snapshot date while a run is writing it. Only the
// holder may write that date's facts and snapshot, so two collectors sharing a
// database cannot delete each other's rows.
export interface IWalletStatsLock {
  chain: string;
  network: string;
  date: string; // YYYY-MM-DD, matches walletstats.date
  owner: string; // random per run
  expiresAt: Date;
}

export class WalletStatsLockModel extends BaseModel<IWalletStatsLock> {
  constructor(storage?: StorageService) {
    super('walletstatslocks', storage);
  }

  allowedPaging = [];

  onConnect() {
    // The unique index is what makes acquire exclusive.
    return Promise.all([
      this.collection.createIndex({ chain: 1, network: 1, date: 1 }, { unique: true, background: true }),
      // Housekeeping only: an expired lock is already free to take, this just clears it out.
      this.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, background: true })
    ]);
  }

  // Takes the lock if nobody holds it or the holder's lease ran out. The filter only
  // matches an expired lock, so against a live one the upsert tries an insert and the
  // unique index refuses it.
  async acquire(params: { chain: string; network: string; date: string; owner: string; now: Date; ttlMs: number }) {
    const { chain, network, date, owner, now, ttlMs } = params;
    try {
      await this.collection.updateOne(
        { chain, network, date, expiresAt: { $lte: now } },
        { $set: { owner, expiresAt: new Date(now.getTime() + ttlMs) } },
        { upsert: true }
      );
      return true;
    } catch (err: any) {
      if (err?.code === 11000) {
        return false;
      }
      throw err;
    }
  }

  // Extends the lease. False means another run took the lock after ours expired.
  async renew(params: { chain: string; network: string; date: string; owner: string; now: Date; ttlMs: number }) {
    const { chain, network, date, owner, now, ttlMs } = params;
    const result = await this.collection.updateOne(
      { chain, network, date, owner },
      { $set: { expiresAt: new Date(now.getTime() + ttlMs) } }
    );
    return result.matchedCount === 1;
  }

  async release(params: { chain: string; network: string; date: string; owner: string }) {
    const { chain, network, date, owner } = params;
    await this.collection.deleteOne({ chain, network, date, owner });
  }
}

export const WalletStatsLockStorage = new WalletStatsLockModel();
