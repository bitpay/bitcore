import { randomUUID } from 'crypto';
import { Defaults } from './common/defaults';
import logger from './logger';
import { Storage } from './storage';
import type { AssetMetadata, CoinGeckoService } from '../externalservices/coingecko';

const CACHE_ID = 'assetMetadata:v1';
const CHECK_INTERVAL_MS = 15 * 60 * 1000;
const RETRY_INTERVAL_MS = 60 * 60 * 1000;
const REFRESH_LEAD_MS = 60 * 60 * 1000;

type Snapshot = Partial<AssetMetadata> & {
  _id: string;
  updatedAt?: number;
  tokenMarketsUpdatedAt?: number;
  refreshAfter: number;
  refreshId?: string;
};

function snapshots(storage: Storage) {
  return storage.db.collection<Snapshot>(Storage.collections.CACHE);
}

// Older publishers can advance updatedAt without replacing the private token map.
export async function readTokenMarket(storage: Storage, assetKey: string) {
  if (!storage?.db) return;
  const now = Date.now();
  try {
    const doc = await snapshots(storage).findOne({
      _id: CACHE_ID,
      tokenMarketsUpdatedAt: { $gt: now - Defaults.COIN_GECKO_CACHE_DURATION, $lte: now }
    }, { projection: { _id: 0, updatedAt: 1, tokenMarketsUpdatedAt: 1, [`tokenMarkets.${assetKey}`]: 1 } });
    // MongoDB 3.4 cannot compare fields in the query. Compare values from the same read.
    if (doc?.updatedAt == null || doc.tokenMarketsUpdatedAt !== doc.updatedAt) return;
    return doc.tokenMarkets?.[assetKey];
  } catch {
    logger.warn('Could not read cached CoinGecko token market');
  }
}

// Never wait for the provider on a public request. Project out the large
// contract map in MongoDB when the app is only seeding its default coins.
export async function readAssetMetadata(storage: Storage, nativeOnly: boolean) {
  const doc = await snapshots(storage).findOne({ _id: CACHE_ID }, {
    projection: { _id: 0, updatedAt: 1, native: 1, ...(!nativeOnly && { tokens: 1 }) }
  });
  if (doc?.updatedAt == null) return null;
  return { updatedAt: doc.updatedAt, assets: { ...doc.native, ...doc.tokens } };
}

export async function refreshAssetMetadata(storage: Storage, provider: Pick<CoinGeckoService, 'fetchAssetMetadata'>) {
  const cache = snapshots(storage);
  const now = Date.now();
  const current = await cache.findOne({ _id: CACHE_ID }, { projection: { refreshAfter: 1 }, readPreference: 'primary' });
  if (current?.refreshAfter > now) return;

  // Claim only the version we just read. The unique _id resolves concurrent
  // first inserts. A crash or a failed fetch leaves the old snapshot readable.
  const refreshId = randomUUID();
  try {
    const claim = await cache.updateOne(
      { _id: CACHE_ID, refreshAfter: current?.refreshAfter ?? null },
      { $set: { refreshId, refreshAfter: now + RETRY_INTERVAL_MS } },
      { upsert: !current, w: 1 }
    );
    if (!claim.modifiedCount && !claim.upsertedCount) return;
  } catch (err) {
    if (!current && err.code === 11000) return;
    throw err;
  }

  const { native, tokens, tokenMarkets } = await provider.fetchAssetMetadata();
  const updatedAt = Date.now();
  // Leave time for the next polling tick and provider requests before mappings expire.
  const refreshAfter = updatedAt + Defaults.COIN_GECKO_CACHE_DURATION - REFRESH_LEAD_MS;
  // Publish both scopes together. A late refresh cannot replace a newer one.
  const result = await cache.updateOne({ _id: CACHE_ID, refreshId }, {
    $set: { native, tokens, tokenMarkets, updatedAt, tokenMarketsUpdatedAt: updatedAt, refreshAfter },
    $unset: { refreshId: '' }
  }, { w: 1 });
  if (result.modifiedCount) logger.info('Updated asset metadata for %d token contracts', Object.keys(tokens).length);
}

export function startAssetMetadataRefresh(storage: Storage, provider: Pick<CoinGeckoService, 'fetchAssetMetadata'>) {
  const refresh = () => refreshAssetMetadata(storage, provider).catch(err => {
    logger.warn('Asset metadata refresh failed. Keeping any cached snapshot. %o', { status: err?.statusCode });
  });
  refresh();
  return setInterval(refresh, CHECK_INTERVAL_MS).unref();
}
