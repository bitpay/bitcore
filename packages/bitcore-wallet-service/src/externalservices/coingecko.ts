import { promisify } from 'node:util';
import { Validation } from '@bitpay-labs/crypto-wallet-core';
import * as request from 'request';
import config from '../config';
import { readTokenMarket } from '../lib/assetmetadata';
import { Constants } from '../lib/common/constants';
import { Defaults } from '../lib/common/defaults';
import logger from '../lib/logger';
import { priceAlertToken } from '../lib/model/pricealert';
import { Storage } from '../lib/storage';
import type { PriceAlertAsset, ResolvedPriceAlertAsset } from '../lib/model/pricealert';
import type { Request } from 'express';

type CoinMarketStats = {
  symbol: string;
  name: string;
  image?: string;
  price: number | null;
  high52w: number | null;
  low52w: number | null;
  volume24h: number | null;
  circulatingSupply: number | null;
  marketCap: number | null;
  lastUpdated?: string;
  about?: string;
};

type FiatRatePoint = { ts: number; rate: number };

type AssetMarket = {
  marketId?: string;
  marketCapUsd: number | null;
  isStableCoin: boolean;
  // Absent for unranked assets and snapshots published before classification.
  isRehypothecated?: boolean;
};
type MarketIdentity = { id: string; name?: string; symbol?: string };
type TokenMarket = Required<MarketIdentity>;
export type AssetMetadata = {
  native: Record<string, AssetMarket>;
  tokens: Record<string, AssetMarket>;
  tokenMarkets: Record<string, TokenMarket>;
};

type TokenListToken = {
  chainId: number;
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  logoURI: string;
};

type CoinGeckoRequest = Pick<Request, 'params' | 'query'>;

const SUPPORTED_FIAT_CODES = new Set<string>(Defaults.FIAT_CURRENCIES.map(f => f.code));

const ALLOWED_NUMERIC_DAYS = new Set([1, 7, 30, 90, 365, 1825]);

// CoinGecko's documented all-time value for `market_chart` is the literal string `max`
const ALL_TIME_DAYS = 'max';

type FiatRateNumericDays = 1 | 7 | 30 | 90 | 365 | 1825;
type FiatRateDays = FiatRateNumericDays | typeof ALL_TIME_DAYS;

const MAX_QUERY_PARAM_LENGTH = 64;
const CHAIN_PARAM_PATTERN = /^[a-z0-9-_]+$/i;

const COIN_GECKO_REQUEST_TIMEOUT_MS = 15000;
const MARKET_PAGE_SIZE = 250;
const MAX_ENCODED_IDS_LENGTH = 6144;
const KEYLESS_METADATA_DELAY_MS = 15_000;
const MAX_METADATA_CONTRACT_LOOKUPS = 50;
const tokenListCacheKey = (name: string) => `cgTokenList:${name}`;
const encodedIdLength = (id: string) => new URLSearchParams({ id }).toString().length;

/**
 * Default market-stats / fiat-rates coins when the caller does not specify a coin.
 *
 * Intentionally limited to the subset shown by default in the BitPay app's Exchange Rates view,
 * and cached in the DB.
 */
const DEFAULT_COINS: Record<string, string> = {
  btc: 'bitcoin',
  bch: 'bitcoin-cash',
  doge: 'dogecoin',
  eth: 'ethereum',
  ltc: 'litecoin',
  pol: 'polygon-ecosystem-token',
  sol: 'solana',
  xrp: 'ripple',
  arc: 'usd-coin',
};

const DEFAULT_COIN_ENTRIES = Object.entries(DEFAULT_COINS);
const DEFAULT_IDS = DEFAULT_COIN_ENTRIES.map(([, id]) => id);
const DEFAULT_ID_SET = new Set(DEFAULT_IDS);

type EvmChain = (typeof Constants.EVM_CHAINS)[keyof typeof Constants.EVM_CHAINS];
type SvmChain = (typeof Constants.SVM_CHAINS)[keyof typeof Constants.SVM_CHAINS];
type BitPayTokenChain = EvmChain | SvmChain;

const CHAIN_ALIASES = {
  pol: Constants.EVM_CHAINS.MATIC
} as const satisfies Record<string, BitPayTokenChain>;

const COINGECKO_PLATFORM_ID_BY_CHAIN = {
  [Constants.EVM_CHAINS.ARC]: 'arc',
  [Constants.EVM_CHAINS.ARB]: 'arbitrum-one',
  [Constants.EVM_CHAINS.BASE]: 'base',
  [Constants.EVM_CHAINS.ETH]: 'ethereum',
  [Constants.EVM_CHAINS.MATIC]: 'polygon-pos',
  [Constants.EVM_CHAINS.OP]: 'optimistic-ethereum',
  [Constants.SVM_CHAINS.SOL]: 'solana'
} as const satisfies Record<BitPayTokenChain, string>;

const CHAIN_BY_COINGECKO_PLATFORM_ID = Object.entries(COINGECKO_PLATFORM_ID_BY_CHAIN).reduce(
  (acc, [chain, platformId]) => {
    acc[platformId] = chain as BitPayTokenChain;
    return acc;
  },
  {} as Record<string, BitPayTokenChain>
);

function isBitPayTokenChain(value: string): value is BitPayTokenChain {
  return Object.prototype.hasOwnProperty.call(COINGECKO_PLATFORM_ID_BY_CHAIN, value);
}

const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);

function badRequest(message: string): Error {
  const err: any = new Error(message);
  err.statusCode = 400;
  return err;
}

function getQueryString(query: Record<string, unknown> | undefined, key: string): string | undefined {
  const raw = first(query?.[key]);
  if (raw === undefined || raw === null) return undefined;

  const s = (typeof raw === 'string' ? raw : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : '')
    .trim();

  if (!s) return undefined;
  if (s.length > MAX_QUERY_PARAM_LENGTH) throw badRequest('Query param too long');
  return s;
}

function validateQueryParam(query: Record<string, unknown> | undefined, key: string): string | undefined {
  try {
    return getQueryString(query, key);
  } catch {
    throw badRequest(`Unsupported ${key}`);
  }
}

function isAllowedNumericDays(value: number): value is FiatRateNumericDays {
  return ALLOWED_NUMERIC_DAYS.has(value);
}

function parseFiatRateNumericDays(raw: string): FiatRateNumericDays {
  const parsed = +raw;
  if (!isAllowedNumericDays(parsed)) throw badRequest('Invalid days');
  return parsed;
}

function parseCoinChainTokenAddress(
  query: Record<string, unknown> | undefined
): { coin?: string; chain?: string; tokenAddress?: string } {
  return {
    coin: validateQueryParam(query, 'coin'),
    chain: validateQueryParam(query, 'chain'),
    tokenAddress: validateQueryParam(query, 'tokenAddress')
  };
}

function normalizeChainSafe(chain: unknown): string | undefined {
  const c = (chain ?? '').toString().trim().toLowerCase();
  if (!c) return undefined;
  if (c.length > MAX_QUERY_PARAM_LENGTH) return undefined;
  if (!CHAIN_PARAM_PATTERN.test(c)) return undefined;

  const normalizedChain = CHAIN_ALIASES[c] || (isBitPayTokenChain(c) ? c : undefined);

  if (!normalizedChain) return undefined;

  return COINGECKO_PLATFORM_ID_BY_CHAIN[normalizedChain];
}

function asNumberOrNull(value: any): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isRank(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isValidTokenAddressForPlatform(tokenAddress: string, platformId: string): boolean {
  const chain = CHAIN_BY_COINGECKO_PLATFORM_ID[platformId];
  if (!chain) return false;
  return Validation.validateAddress(chain, 'mainnet', tokenAddress);
}

function metadataToken(chain: BitPayTokenChain, address: unknown) {
  if (typeof address !== 'string' || !address) return;
  const token = priceAlertToken(chain, address);
  if (chain === Constants.EVM_CHAINS.ARC && token.tokenAddress === Constants.ARC.USDC_CONTRACT_ADDRESS) return;
  return token;
}

// Shared local selector validation: disabling never needs a provider lookup.
export function canonicalCoinGeckoAsset(query: Record<string, unknown>, ignoreTokenCoin = false): PriceAlertAsset {
  const { coin, chain, tokenAddress } = parseCoinChainTokenAddress(
    ignoreTokenCoin && query.tokenAddress ? { ...query, coin: undefined } : query
  );
  const sym = coin?.toLowerCase();
  const platformId = normalizeChainSafe(chain);
  if (chain && !tokenAddress) {
    if (!platformId) throw badRequest('Unsupported chain');
    throw badRequest('chain is only supported for token lookups; provide tokenAddress or omit chain for native coins');
  }
  if (tokenAddress) {
    if (!platformId) throw badRequest('tokenAddress requires valid chain');
    if (!isValidTokenAddressForPlatform(tokenAddress, platformId)) throw badRequest('Invalid tokenAddress');
    const normalizedChain = CHAIN_BY_COINGECKO_PLATFORM_ID[platformId];
    return { ...priceAlertToken(normalizedChain, tokenAddress), ...(sym ? { coin: sym } : {}) };
  }
  if (!sym || !Object.prototype.hasOwnProperty.call(DEFAULT_COINS, sym)) {
    throw badRequest('Unsupported coin. For token symbols, pass `chain` and `tokenAddress`.');
  }
  return { assetKey: `native:${sym}`, coin: sym };
}

function hasDisplayMetadata(value: { name?: string; symbol?: string }): value is { name: string; symbol: string } {
  return typeof value?.name === 'string' && !!value.name.trim() && typeof value?.symbol === 'string' && !!value.symbol.trim();
}

function isTokenMarket(value?: MarketIdentity): value is TokenMarket {
  return typeof value?.id === 'string' && !!value.id && !/[,\s]/.test(value.id) &&
    encodedIdLength(value.id) <= MAX_ENCODED_IDS_LENGTH && hasDisplayMetadata(value);
}

function priceAlertMetadata(metadata?: { name?: string; symbol?: string }) {
  if (!hasDisplayMetadata(metadata)) throw badRequest('CoinGecko asset metadata unavailable');
  return { name: metadata.name, symbol: metadata.symbol.toUpperCase() };
}

export class CoinGeckoService {
  request: any = request;
  storage: Storage;

  constructor(storage: Storage) {
    this.storage = storage;
  }

  private coinGeckoGetCredentials(): { API: string; API_KEY?: string } {
    if (!config.coinGecko) throw new Error('coinGecko missing credentials');
    return { API: config.coinGecko.api, API_KEY: config.coinGecko.apiKey };
  }

  private coinGeckoGetHeaders(apiKey?: string): Record<string, string | undefined> {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'bitcore-wallet-service',
      ...(apiKey ? { 'x-cg-pro-api-key': apiKey } : {})
    };
  }

  private cgUrl(path: string, params?: Record<string, string | number | boolean | undefined>): string {
    const { API } = this.coinGeckoGetCredentials();
    const base = API.endsWith('/') ? API.slice(0, -1) : API;
    const url = new URL(path.startsWith('/') ? `${base}${path}` : `${base}/${path}`);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v === undefined) continue;
        url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  private async withGlobalCache<T>(
    cacheKey: string,
    duration: number,
    fetcher: () => Promise<T>,
    logName = cacheKey
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      this.storage.checkAndUseGlobalCache(cacheKey, duration, async (err, values, oldvalues) => {
        if (err) logger.warn('%s cache check failed: %o', logName, err);
        if (values !== undefined && values !== null) return resolve(values);

        try {
          const fetched = await fetcher();
          this.storage.storeGlobalCache(cacheKey, fetched, storeErr => {
            if (storeErr) logger.warn('Could not cache %s: %o', logName, storeErr);
            resolve(fetched);
          });
        } catch (e: any) {
          if (e?.statusCode === 429 && oldvalues) return resolve(oldvalues);
          if (oldvalues) {
            logger.warn('Using old cached %s values', logName);
            return resolve(oldvalues);
          }
          reject(e);
        }
      });
    });
  }

  private coinGeckoGetJson(url: string, headers: Record<string, string | undefined>): Promise<any> {
    return new Promise((resolve, reject) => {
      this.request.get(url, { headers, json: true, timeout: COIN_GECKO_REQUEST_TIMEOUT_MS }, (err, data) => {
        const body = data?.body;
        const status = body?.status;
        const httpStatusCode = data?.statusCode;
        const coinGeckoErrorCode = status?.error_code;

        if (err) {
          logger.error('CoinGecko request failed: %o', { url, httpStatusCode, coinGeckoErrorCode, err, body });
          return reject(err.body ?? err);
        }

        if (httpStatusCode === 429 || coinGeckoErrorCode === 429) {
          logger.warn('CoinGecko rate limit: %o', { url, httpStatusCode, coinGeckoErrorCode, body });
          const rateLimitErr: any = new Error('coinGecko rate limit');
          rateLimitErr.statusCode = 429;
          rateLimitErr.coinGeckoErrorCode = coinGeckoErrorCode;
          rateLimitErr.body = body;
          return reject(rateLimitErr);
        }

        const hasCoinGeckoError = !!(status?.error_code || status?.error_message);
        if ((httpStatusCode && httpStatusCode >= 400) || hasCoinGeckoError) {
          logger.error('CoinGecko request failed: %o', { url, httpStatusCode, coinGeckoErrorCode, body });
          const cgErr: any = new Error(status?.error_message || body?.status || 'coinGecko error');
          cgErr.statusCode = httpStatusCode || coinGeckoErrorCode;
          cgErr.coinGeckoErrorCode = coinGeckoErrorCode;
          cgErr.body = body;
          return reject(cgErr);
        }

        resolve(body);
      });
    });
  }

  private async resolveCoinGeckoId(coin: string | undefined, chain?: unknown, tokenAddress?: string): Promise<string> {
    return (await this.resolveMarket(coin, chain, tokenAddress)).id;
  }

  private async resolveMarket(coin: string | undefined, chain?: unknown, tokenAddress?: string): Promise<MarketIdentity> {
    const asset = canonicalCoinGeckoAsset({ coin, chain: first(chain), tokenAddress });
    const sym = (coin || '').trim().toLowerCase();
    if (sym.length > MAX_QUERY_PARAM_LENGTH) throw badRequest('Unsupported coin');
    if (asset.tokenAddress) {
      const platformId = normalizeChainSafe(asset.chain);
      // Existing market/rate endpoints preserve the supplied contract spelling.
      // Price-alert callers pass the canonical address before reaching this method.
      const normalizedTokenAddress = tokenAddress.trim();
      const { API_KEY } = this.coinGeckoGetCredentials();
      const headers = this.coinGeckoGetHeaders(API_KEY);
      try {
        const url = this.cgUrl(
          `/v3/coins/${encodeURIComponent(platformId)}/contract/${encodeURIComponent(normalizedTokenAddress)}`
        );
        const body = await this.coinGeckoGetJson(url, headers);
        const id = (body?.id ?? '').toString().trim().toLowerCase();
        if (!id) throw badRequest('Unsupported tokenAddress');
        const tokenSymbol = (body?.symbol ?? '').toString().trim().toLowerCase();
        if (sym && (!tokenSymbol || tokenSymbol !== sym)) throw badRequest('tokenAddress does not match coin');
        const tokenAssetPlatformId = (body?.asset_platform_id ?? '').toString().trim().toLowerCase();
        const platforms = body?.platforms;
        const detailPlatforms = body?.detail_platforms;
        const platformKeys = (obj: any) => (obj && typeof obj === 'object' ? Object.keys(obj).map(k => k.toLowerCase()) : []);
        const platformSignals = [
          ...(tokenAssetPlatformId ? [tokenAssetPlatformId] : []),
          ...platformKeys(platforms),
          ...platformKeys(detailPlatforms)
        ];
        if (platformSignals.length > 0 && !platformSignals.includes(platformId)) {
          throw badRequest('tokenAddress does not match chain');
        }
        if (asset.chain === Constants.SVM_CHAINS.SOL) {
          // CoinGecko can match mints case-insensitively. The top-level address may belong to another chain.
          const mints = [platforms?.solana, detailPlatforms?.solana?.contract_address].filter(mint => mint != null);
          if (!mints.length || mints.some(mint => mint !== asset.tokenAddress)) {
            throw badRequest('Unsupported tokenAddress');
          }
        }
        return { id, name: body?.name, symbol: tokenSymbol };
      } catch (e: any) {
        if (e?.statusCode === 404) {
          throw badRequest('Unsupported tokenAddress');
        }
        throw e;
      }
    }

    if (!sym) throw badRequest('Unsupported coin');

    const defaultId = DEFAULT_COINS[sym];
    if (defaultId) return { id: defaultId };

    // Coin-only requests are intentionally restricted to DEFAULT_COINS.
    // Tokens must be requested with both chain + tokenAddress.
    throw badRequest('Unsupported coin. For token symbols, pass `chain` and `tokenAddress`.');
  }

  async resolvePriceAlertAsset(query: Record<string, unknown>): Promise<ResolvedPriceAlertAsset> {
    const asset = canonicalCoinGeckoAsset(query);
    let market: MarketIdentity = asset.tokenAddress ? await readTokenMarket(this.storage, asset.assetKey) : undefined;
    if (!isTokenMarket(market)) {
      market = await this.resolveMarket(asset.coin, asset.chain, asset.tokenAddress);
    } else if (asset.coin && market.symbol.trim().toLowerCase() !== asset.coin) {
      throw badRequest('tokenAddress does not match coin');
    }
    const metadata = asset.tokenAddress ? priceAlertMetadata(market) : await this.withGlobalCache(
      `cgPriceAlertMetadata:${market.id}`, Defaults.COIN_GECKO_CACHE_DURATION, async () => {
        const headers = this.coinGeckoGetHeaders(this.coinGeckoGetCredentials().API_KEY);
        const rows = await this.fetchMarketRows([market.id], 'usd', headers);
        return priceAlertMetadata(rows.get(market.id));
      });
    const tokenAsset = { ...asset };
    delete tokenAsset.coin;
    return { ...(asset.tokenAddress ? tokenAsset : asset), providerId: market.id, name: metadata.name, symbol: metadata.symbol };
  }

  // Alert observations intentionally bypass withGlobalCache and its stale fallback.
  async priceAlertPrices(ids: string[], codes: string[]): Promise<any> {
    if (!ids.length || ids.length > 515) throw new Error('Invalid CoinGecko price batch');
    const { API_KEY } = this.coinGeckoGetCredentials();
    return this.coinGeckoGetJson(this.cgUrl('/v3/simple/price', {
      ids: ids.join(','), vs_currencies: codes.map(code => code.toLowerCase()).join(','),
      include_24hr_change: true, include_last_updated_at: true, precision: 'full'
    }), this.coinGeckoGetHeaders(API_KEY));
  }

  private async fetchFiatRatesForId(id: string, vsCurrency: string, days: FiatRateDays): Promise<FiatRatePoint[]> {
    const { API_KEY } = this.coinGeckoGetCredentials();
    const headers = this.coinGeckoGetHeaders(API_KEY);

    const params: Record<string, string | number | boolean | undefined> = { vs_currency: vsCurrency, days };
    if (days === ALL_TIME_DAYS || days >= 90) params.interval = 'daily';

    const url = this.cgUrl(`/v3/coins/${encodeURIComponent(id)}/market_chart`, params);
    const body = await this.coinGeckoGetJson(url, headers);

    const prices = Array.isArray(body?.prices) ? body.prices : null;
    if (!prices) throw new Error('CoinGecko market_chart response missing prices');

    return prices
      .map((p: any) => ({ ts: p?.[0], rate: p?.[1] }))
      .filter((p: any) => typeof p.ts === 'number' && typeof p.rate === 'number');
  }

  private async getFiatRatesForId(
    id: string,
    vsCurrency: string,
    days: FiatRateDays,
    useDbCache: boolean
  ): Promise<FiatRatePoint[]> {
    if (!useDbCache) return this.fetchFiatRatesForId(id, vsCurrency, days);

    const cacheKey = `cgFiatRates:${id}:${vsCurrency}:${days}`;
    return this.withGlobalCache(cacheKey, Defaults.COIN_GECKO_MARKET_STATS_CACHE_DURATION, () =>
      this.fetchFiatRatesForId(id, vsCurrency, days)
    );
  }

  private marketRowsUrl(ids: string[], vsCurrency: string, includeRehypothecated?: boolean) {
    return this.cgUrl('/v3/coins/markets', {
      vs_currency: vsCurrency,
      ids: ids.join(','),
      include_rehypothecated: includeRehypothecated,
      order: 'market_cap_desc',
      per_page: MARKET_PAGE_SIZE,
      page: 1,
      sparkline: false
    });
  }

  private async fetchMarketRows(ids: string[], vsCurrency: string, headers: Record<string, string | undefined>) {
    const marketsBody = await this.coinGeckoGetJson(this.marketRowsUrl(ids, vsCurrency), headers);
    if (!Array.isArray(marketsBody)) throw new Error('Could not get market data');

    const marketById = new Map<string, any>();
    for (const m of marketsBody) {
      const id = (m?.id ?? '').toString().toLowerCase();
      if (id) marketById.set(id, m);
    }
    return marketById;
  }

  private async fetchMarketStats(ids: string[], vsCurrency: string): Promise<CoinMarketStats[]> {
    const { API_KEY } = this.coinGeckoGetCredentials();
    const headers = this.coinGeckoGetHeaders(API_KEY);
    const marketById = await this.fetchMarketRows(ids, vsCurrency, headers);
    const stats = await Promise.all(
      ids.map(async id => {
        const market = marketById.get(id);
        if (!market) throw new Error(`Could not get market data for '${id}'`);

        const chartUrl = this.cgUrl(`/v3/coins/${encodeURIComponent(id)}/market_chart`, {
          vs_currency: vsCurrency,
          days: 365,
          interval: 'daily'
        });

        const infoUrl = this.cgUrl(`/v3/coins/${encodeURIComponent(id)}`, {
          localization: false,
          tickers: false,
          market_data: false,
          community_data: false,
          developer_data: false,
          sparkline: false
        });

        const [chartBody, infoBody] = await Promise.all([
          this.coinGeckoGetJson(chartUrl, headers),
          this.coinGeckoGetJson(infoUrl, headers)
        ]);

        const prices = Array.isArray(chartBody?.prices) ? chartBody.prices : [];
        let high52w: number | null = null;
        let low52w: number | null = null;
        for (const p of prices) {
          const price = p?.[1];
          if (typeof price !== 'number') continue;
          if (high52w === null || price > high52w) high52w = price;
          if (low52w === null || price < low52w) low52w = price;
        }

        const about = infoBody?.description?.en;

        return {
          symbol: (market?.symbol || '').toString().toUpperCase(),
          name: (market?.name || id).toString(),
          image: typeof market?.image === 'string' ? market.image : undefined,
          price: asNumberOrNull(market?.current_price),
          high52w,
          low52w,
          volume24h: asNumberOrNull(market?.total_volume),
          circulatingSupply: asNumberOrNull(market?.circulating_supply),
          marketCap: asNumberOrNull(market?.market_cap),
          lastUpdated: typeof market?.last_updated === 'string' ? market.last_updated : undefined,
          about: typeof about === 'string' ? about : undefined
        } as CoinMarketStats;
      })
    );

    return stats;
  }

  async coinGeckoGetMarketStats(req: CoinGeckoRequest): Promise<CoinMarketStats[]> {
    const currency = (req.params?.['code'] || 'USD').toString().toUpperCase();
    if (!SUPPORTED_FIAT_CODES.has(currency)) throw badRequest(`Unsupported fiat currency code '${currency}'`);

    const vsCurrency = currency.toLowerCase();

    const { coin: coinParam, chain: chainParam, tokenAddress: tokenAddressParam } = parseCoinChainTokenAddress(req.query);

    let ids: string[];
    let cacheKey: string | null = null;

    if (coinParam || chainParam || tokenAddressParam) {
      const id = await this.resolveCoinGeckoId(coinParam, chainParam, tokenAddressParam);
      ids = [id];
      if (DEFAULT_ID_SET.has(id)) cacheKey = `cgMarketStats:${vsCurrency}:${id}`;
    } else {
      ids = DEFAULT_IDS.slice();
      cacheKey = `cgMarketStats:${vsCurrency}`;
    }

    if (!cacheKey) return this.fetchMarketStats(ids, vsCurrency);

    return this.withGlobalCache(cacheKey, Defaults.COIN_GECKO_MARKET_STATS_CACHE_DURATION, () =>
      this.fetchMarketStats(ids, vsCurrency)
    );
  }

  async coinGeckoGetFiatRates(req: CoinGeckoRequest): Promise<Record<string, FiatRatePoint[]> | FiatRatePoint[]> {
    const currency = (req.params?.['code'] || '').toString().toUpperCase();
    if (!SUPPORTED_FIAT_CODES.has(currency)) throw badRequest(`Unsupported fiat currency code '${currency}'`);

    const vsCurrency = currency.toLowerCase();

    const { coin: coinParam, chain: chainParam, tokenAddress: tokenAddressParam } = parseCoinChainTokenAddress(req.query);

    // An omitted `days` means ALL-time history.
    let days: FiatRateDays = ALL_TIME_DAYS;
    try {
      const daysParam = getQueryString(req.query, 'days');
      if (daysParam !== undefined) {
        days = parseFiatRateNumericDays(daysParam);
      }
    } catch {
      throw badRequest('Invalid days');
    }

    if (coinParam || chainParam || tokenAddressParam) {
      const id = await this.resolveCoinGeckoId(coinParam, chainParam, tokenAddressParam);
      const useDbCache = DEFAULT_ID_SET.has(id);
      return this.getFiatRatesForId(id, vsCurrency, days, useDbCache);
    }

    const tasks = DEFAULT_COIN_ENTRIES.map(([, id]) => this.getFiatRatesForId(id, vsCurrency, days, true));
    const results = await Promise.allSettled(tasks);

    const out: Record<string, FiatRatePoint[]> = {};
    for (const [i, r] of results.entries()) {
      const coin = DEFAULT_COIN_ENTRIES[i][0];
      if (r.status === 'fulfilled') out[coin] = r.value;
      else {
        const reason: any = r.reason;
        logger.warn('CoinGecko fiat rates fetch failed: %o', {
          coin,
          statusCode: reason?.statusCode,
          err: reason?.message || reason
        });
      }
    }

    return out;
  }

  // A single provider ID can represent several contracts. Never join by ticker.
  async fetchAssetMetadata(): Promise<AssetMetadata> {
    const { API_KEY } = this.coinGeckoGetCredentials();
    const headers = this.coinGeckoGetHeaders(API_KEY);
    const list = await this.coinGeckoGetJson(this.cgUrl('/v3/coins/list', { include_platform: true }), headers);
    if (!Array.isArray(list)) throw new Error('Invalid CoinGecko coin list');
    // Keyless requests share an IP quota. Space only this background job's
    // subsequent calls, leaving user requests and price alert polling alone.
    const pace = async () => {
      if (!API_KEY) await new Promise(resolve => setTimeout(resolve, KEYLESS_METADATA_DELAY_MS));
    };
    const getNext = async (url: string) => {
      await pace();
      return this.coinGeckoGetJson(url, headers);
    };

    const platforms = Object.entries(CHAIN_BY_COINGECKO_PLATFORM_ID);
    const contracts = new Map<string, string | null>();
    const marketsById = new Map<string, TokenMarket>();
    for (const coin of list) {
      const id = coin?.id;
      if (typeof id !== 'string' || !id || id.includes(',') || !coin.platforms) continue;
      if (isTokenMarket(coin)) marketsById.set(id, { id, name: coin.name, symbol: coin.symbol });
      for (const [platform, chain] of platforms) {
        const token = metadataToken(chain, coin.platforms[platform]);
        if (!token || !isValidTokenAddressForPlatform(token.tokenAddress, platform)) continue;
        const previous = contracts.get(token.assetKey);
        // Omit ambiguous contracts instead of picking whichever provider record came last.
        contracts.set(token.assetKey, previous === undefined || previous === id ? id : null);
      }
    }
    const ids = new Set(DEFAULT_IDS);
    for (const id of contracts.values()) if (id) ids.add(id);
    if (![...contracts.values()].some(Boolean)) throw new Error('CoinGecko returned no supported token contracts');

    // Fetch sequentially to preserve keyless pacing. Categories can share IDs.
    const stablecoins = await this.fetchStablecoinIds('stablecoins', getNext);
    const bridged = await this.fetchStablecoinIds('bridged-stablecoins', getNext);
    for (const id of bridged) stablecoins.add(id);
    const markets = new Map<string, AssetMarket>();
    const marketData = (marketId: string, row?: Record<string, unknown>): AssetMarket => {
      const cap = asNumberOrNull(row?.market_cap);
      const market: AssetMarket = {
        marketId,
        marketCapUsd: cap !== null && cap >= 0 ? cap : null,
        isStableCoin: stablecoins.has(marketId)
      };
      // Only a rank in the inclusive list plus an explicit null standard rank identifies a derivative.
      if (isRank(row?.market_cap_rank)) market.isRehypothecated = false;
      else if (row?.market_cap_rank === null && isRank(row.market_cap_rank_with_rehypothecated)) {
        market.isRehypothecated = true;
      }
      return market;
    };
    const fetchBatch = async (batch: string[], { optional = false } = {}) => {
      const rows = await getNext(this.marketRowsUrl(batch, 'usd', true));
      if (!Array.isArray(rows) || !rows.length) throw new Error('Invalid CoinGecko market batch');
      const missing = new Set(batch);
      for (const row of rows) {
        if (!missing.delete(row?.id)) {
          if (optional) continue;
          throw new Error('Invalid or repeated CoinGecko market ID');
        }
        markets.set(row.id, marketData(row.id, row));
      }
      for (const id of missing) markets.set(id, marketData(id));
    };
    for (const batch of this.priceIdBatches(ids)) await fetchBatch(batch);

    // Optional lookups run last so a rate limit cannot block the main snapshot.
    const extraIds = await this.resolveCachedContracts(contracts, ids, marketsById, pace);
    for (const batch of this.priceIdBatches(extraIds)) {
      try {
        await fetchBatch(batch, { optional: true });
      } catch (err) {
        logger.warn('Could not price additional CoinGecko contracts', { status: err?.statusCode });
        if (err?.statusCode === 429) break;
      }
    }

    const native = Object.fromEntries(DEFAULT_COIN_ENTRIES.map(([coin, id]) => [`native:${coin}`, markets.get(id)]));
    const tokens: Record<string, AssetMarket> = {};
    const tokenMarkets: Record<string, TokenMarket> = {};
    for (const [key, id] of contracts) {
      if (!id) continue;
      tokens[key] = markets.get(id) ?? marketData(id);
      const market = marketsById.get(id);
      if (market) tokenMarkets[key] = market;
    }
    return { native, tokens, tokenMarkets };
  }

  private async *prioritizedTokenLists() {
    if (!this.storage?.checkAndUseGlobalCache) return;
    const readCache = promisify(this.storage.checkAndUseGlobalCache).bind(this.storage);
    const readTokenList = async (...names: string[]): Promise<TokenListToken[]> => {
      for (const name of names) {
        const list = await readCache(tokenListCacheKey(name), Defaults.COIN_GECKO_CACHE_DURATION)
          .catch(() => logger.warn('Could not read cached CoinGecko tokens for %s', name));
        if (Array.isArray(list) && list.length) return list;
      }
      return [];
    };

    // Give all wallet lists first use of the shared budget. Defer only the missing chains.
    const deferred: [string, BitPayTokenChain][] = [];
    for (const [platform, chain] of Object.entries(CHAIN_BY_COINGECKO_PLATFORM_ID)) {
      const list = await readTokenList(platform);
      if (list.length) yield { platform, chain, list };
      else if (chain !== platform) deferred.push([platform, chain]);
    }
    for (const [platform, chain] of deferred) {
      const aliases = Object.keys(CHAIN_ALIASES).filter(alias => CHAIN_ALIASES[alias] === chain);
      const list = await readTokenList(chain, ...aliases);
      if (list.length) yield { platform, chain, list };
    }
  }

  private async resolveCachedContracts(
    contracts: Map<string, string | null>, ids: Set<string>, marketsById: Map<string, TokenMarket>, pace: () => Promise<void>
  ) {
    const extraIds = new Set<string>();
    let attempts = 0;
    for await (const { platform, chain, list } of this.prioritizedTokenLists()) {
      for (const entry of list) {
        const token = metadataToken(chain, entry?.address);
        if (!token || contracts.has(token.assetKey) || !isValidTokenAddressForPlatform(token.tokenAddress, platform)) continue;

        // A failed lookup must not consume a second attempt for the same contract.
        contracts.set(token.assetKey, null);
        await pace();
        try {
          const market = await this.resolveMarket(undefined, chain, token.tokenAddress);
          const { id } = market;
          if (!id.includes(',') && encodedIdLength(id) <= MAX_ENCODED_IDS_LENGTH) {
            contracts.set(token.assetKey, id);
            if (!marketsById.has(id) && isTokenMarket(market)) marketsById.set(id, market);
            if (!ids.has(id)) extraIds.add(id);
          }
        } catch (err) {
          // Keep resolved aliases but make no further requests, including price batches.
          if (err?.statusCode === 429) return new Set<string>();
        }
        if (++attempts >= MAX_METADATA_CONTRACT_LOOKUPS) return extraIds;
      }
    }
    return extraIds;
  }

  private *priceIdBatches(ids: Set<string>) {
    let batch: string[] = [];
    let length = 0;
    for (const id of ids) {
      // "id=" and the URL-encoded comma separator both occupy three bytes.
      const size = encodedIdLength(id);
      if (size > MAX_ENCODED_IDS_LENGTH) throw new Error('CoinGecko asset ID too long');
      if (batch.length === MARKET_PAGE_SIZE || length + size > MAX_ENCODED_IDS_LENGTH) {
        yield batch;
        batch = [];
        length = 0;
      }
      batch.push(id);
      length += size;
    }
    if (batch.length) yield batch;
  }

  private async fetchStablecoinIds(category: string, getNext: (url: string) => Promise<unknown>) {
    const ids = new Set<string>();
    for (let page = 1; ; page++) {
      const url = this.cgUrl('/v3/coins/markets', {
        vs_currency: 'usd', category, order: 'id_asc', per_page: MARKET_PAGE_SIZE, page, sparkline: false
      });
      const rows = await getNext(url);
      if (!Array.isArray(rows) || (page === 1 && !rows.length)) {
        throw new Error(`Invalid CoinGecko category: ${category}`);
      }
      for (const row of rows) {
        if (typeof row?.id !== 'string' || !row.id || ids.has(row.id)) {
          throw new Error(`Invalid or repeated CoinGecko ID in ${category}`);
        }
        ids.add(row.id);
      }
      if (rows.length < MARKET_PAGE_SIZE) return ids;
    }
  }

  async coinGeckoGetTokens(req: CoinGeckoRequest): Promise<TokenListToken[]> {
    const chain = (req.params?.['chain'] || 'eth').toString();

    const platformId = normalizeChainSafe(chain);
    if (!platformId) {
      throw badRequest(`Unsupported chain '${chain}'`);
    }

    const cacheKey = tokenListCacheKey(platformId);

    const tokenList = await this.withGlobalCache(cacheKey, Defaults.COIN_GECKO_CACHE_DURATION, async () => {
      const { API_KEY } = this.coinGeckoGetCredentials();
      const headers = this.coinGeckoGetHeaders(API_KEY);

      const url = this.cgUrl(`/v3/token_lists/${encodeURIComponent(platformId)}/all.json`);
      const body = await this.coinGeckoGetJson(url, headers);

      const tokens = Array.isArray(body?.tokens) ? body.tokens : null;
      if (!tokens) throw new Error('Could not get tokens list');

      return tokens.map((t: any) => {
        if (!t || typeof t !== 'object') return t;
        const logoURI = t?.logoURI?.includes('/thumb/') ? t.logoURI.replace('/thumb/', '/large/') : t.logoURI;
        return { ...t, logoURI };
      });
    });
    return platformId === 'arc'
      ? tokenList.filter(token => token?.address?.toLowerCase() !== Constants.ARC.USDC_CONTRACT_ADDRESS)
      : tokenList;
  }
}
