import { expect } from 'chai';
import express from 'express';
import { MongoClient } from 'mongodb';
import sinon from 'sinon';
import supertest from 'supertest';
import config from '../src/config';
import { CoinGeckoService } from '../src/externalservices/coingecko';
import { readAssetMetadata, refreshAssetMetadata, startAssetMetadataRefresh } from '../src/lib/assetmetadata';
import { Constants } from '../src/lib/common/constants';
import { Defaults } from '../src/lib/common/defaults';
import logger from '../src/lib/logger';
import { priceAlertOptions } from '../src/lib/pricealerts/config';
import { PriceAlertService } from '../src/lib/pricealerts/service';
import { createRouteHelpers } from '../src/lib/routes/context';
import { error } from '../src/lib/routes/helpers';
import { registerServiceRoutes } from '../src/lib/routes/services';
import { Storage } from '../src/lib/storage';
import testConfig from './test-config';

const eth = '0x' + 'aB'.repeat(20);
const sol = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const differentMint = sol.slice(0, -1) + 'V';
const usdc = { id: 'usd-coin', name: 'USD Coin', symbol: 'usdc' };
const solanaUsdc = {
  ...usdc, contract_address: eth, platforms: { ethereum: eth, solana: sol },
  detail_platforms: { solana: { contract_address: sol } }
};
const coinList = [
  { ...usdc, platforms: { ethereum: eth, solana: sol, arc: Constants.ARC.USDC_CONTRACT_ADDRESS } },
  { id: 'other', name: 'Other', symbol: 'usdc', platforms: { base: eth, unlisted: eth } }
];

describe('CoinGecko asset metadata', () => {
  let previous;
  let cg: CoinGeckoService;
  let calls: URL[];
  let coins;
  let stables;
  let bridged;
  let marketRows: (ids: string[]) => unknown;
  let contract: sinon.SinonStub;

  beforeEach(() => {
    previous = config.coinGecko;
    config.coinGecko = { api: 'https://provider.invalid/api/', apiKey: 'test-key' };
    cg = new CoinGeckoService(null);
    calls = [];
    coins = coinList;
    stables = [[{ id: 'usd-coin' }]];
    bridged = [[{ id: 'bridged-usdc' }]];
    contract = sinon.stub().returns({ statusCode: 200, body: { id: 'usd-coin' } });
    marketRows = ids => ids.map(id => ({ id, market_cap: id === 'usd-coin' ? 200 : 100 }));
    cg.request = {
      get(url, opts, cb) {
        const u = new URL(url);
        calls.push(u);
        expect(opts.headers['User-Agent']).to.equal('bitcore-wallet-service');
        expect(opts.headers['x-cg-pro-api-key']).to.equal(config.coinGecko.apiKey);
        let body;
        switch (u.pathname) {
          case '/api/v3/coins/list':
            expect(u.searchParams.get('include_platform')).to.equal('true');
            body = coins;
            break;
          case '/api/v3/coins/markets': {
            const category = u.searchParams.get('category');
            expect(u.searchParams.get('vs_currency')).to.equal('usd');
            expect(u.searchParams.get('per_page')).to.equal('250');
            if (!category) {
              expect(u.searchParams.get('include_rehypothecated')).to.equal('true');
              expect(u.searchParams.get('page')).to.equal('1');
              body = marketRows(u.searchParams.get('ids').split(','));
              break;
            }
            expect(category).to.be.oneOf(['stablecoins', 'bridged-stablecoins']);
            const pages = category === 'stablecoins' ? stables : bridged;
            body = pages[Number(u.searchParams.get('page')) - 1];
            break;
          }
          default:
            if (u.pathname.includes('/contract/')) return cb(null, contract(u.pathname));
            throw new Error('Unexpected provider request');
        }
        cb(null, { statusCode: 200, body });
      }
    };
  });
  afterEach(() => { config.coinGecko = previous; sinon.restore(); });

  describe('cached token contract fallback', () => {
    const usdcMarket = { marketId: usdc.id, marketCapUsd: 200, isStableCoin: true };
    const unpricedBridged = { marketId: 'bridged-usdc', marketCapUsd: null, isStableCoin: true };
    const alias = '0x' + 'cD'.repeat(20);
    const mint = 'So11111111111111111111111111111111111111112';
    const tokenEntries = (count: number) => Array.from({ length: count }, (_, i) => ({
      address: '0x' + (i + 1).toString(16).padStart(40, '0')
    }));
    const lists = (entries: Record<string, unknown>) => {
      cg.storage = new Storage();
      return sinon.stub(cg.storage, 'checkAndUseGlobalCache').callsFake((key, duration, cb) =>
        cb(null, entries[key]));
    };
    beforeEach(() => {
      sinon.stub(logger, 'error');
      sinon.stub(logger, 'warn');
    });

    it('reads fresh notification caches when platform lists are unavailable', async () => {
      contract.withArgs('/api/v3/coins/solana/contract/' + mint).returns({
        statusCode: 200, body: { ...usdc, platforms: { solana: mint } }
      });
      const read = lists({
        'cgTokenList:eth': [{ address: alias }],
        'cgTokenList:arbitrum-one': [],
        'cgTokenList:arb': [{ address: alias }],
        'cgTokenList:pol': [{ address: alias }],
        'cgTokenList:op': [{ address: alias }],
        'cgTokenList:sol': [{ address: mint }]
      });
      read.withArgs('cgTokenList:optimistic-ethereum').callsArgWith(2, new Error('unavailable'));
      const { tokens } = await cg.fetchAssetMetadata();
      for (const chain of ['eth', 'arb', 'matic', 'op']) {
        expect(tokens[`token:${chain}:${alias.toLowerCase()}`]).to.deep.equal(usdcMarket);
      }
      expect(tokens['token:sol:' + mint]).to.deep.equal(usdcMarket);
      expect(new Set(read.args.map(([key]) => key)).size).to.equal(read.callCount);
      expect(calls.some(u => u.pathname.includes('/token_lists/'))).to.equal(false);
    });

    it('prefers the platform cache, then the chain key, before checking aliases', async () => {
      const read = lists({
        'cgTokenList:ethereum': [{ address: eth }],
        'cgTokenList:eth': [{ address: alias }],
        'cgTokenList:matic': [{ address: alias }],
        'cgTokenList:pol': [{ address: eth }]
      });
      const { tokens } = await cg.fetchAssetMetadata();
      expect(read.calledWith('cgTokenList:eth')).to.equal(false);
      expect(read.calledWith('cgTokenList:pol')).to.equal(false);
      expect(contract.args).to.deep.equal([['/api/v3/coins/polygon-pos/contract/' + alias.toLowerCase()]]);
      expect(tokens).not.to.have.property('token:eth:' + alias.toLowerCase());
    });

    it('resolves wallet contracts across chains before spending the remaining budget on notification lists', async () => {
      lists({ 'cgTokenList:arb': tokenEntries(50), 'cgTokenList:ethereum': [{ address: alias }] });
      contract.callsFake(path => path.includes('/arbitrum-one/')
        ? { statusCode: 404 }
        : { statusCode: 200, body: { id: 'usd-coin' } });

      const { tokens } = await cg.fetchAssetMetadata();
      expect(tokens['token:eth:' + alias.toLowerCase()]).to.deep.equal(usdcMarket);
      expect(contract.firstCall.args[0]).to.equal('/api/v3/coins/ethereum/contract/' + alias.toLowerCase());
      expect(contract.args.filter(([path]) => path.includes('/arbitrum-one/'))).to.have.length(49);
      expect(contract.callCount).to.equal(50);
    });

    it('keeps wallet matches on later chains when the first notification lookup is rate limited', async () => {
      lists({
        'cgTokenList:arb': [{ address: alias }],
        'cgTokenList:solana': [{ address: mint }],
        'cgTokenList:pol': [{ address: alias }]
      });
      contract.callsFake(path => path.includes('/solana/')
        ? { statusCode: 200, body: { ...usdc, detail_platforms: { solana: { contract_address: mint } } } }
        : { statusCode: 429 });

      const { tokens } = await cg.fetchAssetMetadata();
      expect(contract.args).to.deep.equal([
        ['/api/v3/coins/solana/contract/' + mint],
        ['/api/v3/coins/arbitrum-one/contract/' + alias.toLowerCase()]
      ]);
      expect(tokens['token:sol:' + mint]).to.deep.equal(usdcMarket);
    });

    it('does not read notification lists when wallet contracts use the full budget', async () => {
      const read = lists({ 'cgTokenList:arb': [{ address: alias }], 'cgTokenList:ethereum': tokenEntries(50) });
      await cg.fetchAssetMetadata();
      expect(contract.callCount).to.equal(50);
      expect(read.calledWith('cgTokenList:arb')).to.equal(false);
    });

    it('resolves each missing chain and address once and reuses the existing market', async () => {
      lists({
        'cgTokenList:ethereum': [{ address: eth }, { address: alias }, { address: alias.slice(2).toLowerCase() }],
        'cgTokenList:polygon-pos': [{ address: alias }],
        'cgTokenList:solana': [{ address: sol }]
      });
      // The platform map can list a different contract for the same market.
      contract.onFirstCall().returns({ statusCode: 200, body: { id: 'usd-coin', platforms: { ethereum: eth } } });
      contract.onSecondCall().returns({ statusCode: 200, body: { id: 'other', asset_platform_id: 'polygon-pos' } });
      const { tokens } = await cg.fetchAssetMetadata();
      expect(contract.args).to.deep.equal([
        ['/api/v3/coins/ethereum/contract/' + alias.toLowerCase()],
        ['/api/v3/coins/polygon-pos/contract/' + alias.toLowerCase()]
      ]);
      expect(tokens['token:eth:' + alias.toLowerCase()]).to.deep.equal(usdcMarket);
      expect(tokens['token:matic:' + alias.toLowerCase()]).to.deep.equal({ marketId: 'other', marketCapUsd: 100, isStableCoin: false });
      expect(calls.filter(u => u.searchParams.has('ids'))).to.have.length(1);
      expect(calls.some(u => u.pathname.includes('/token_lists/'))).to.equal(false);
    });

    it('preserves mint case and classifies newly resolved contracts using both ranks and stablecoin categories', async () => {
      lists({ 'cgTokenList:solana': [{ address: mint }] });
      const market = { id: 'bridged-usdc', name: 'Bridged USDC', symbol: 'usdc' };
      contract.returns({ statusCode: 200, body: { ...market, platforms: { solana: mint } } });
      const bulk = marketRows;
      marketRows = ids => ids.includes(market.id)
        ? [{ id: market.id, market_cap: 100, market_cap_rank: null, market_cap_rank_with_rehypothecated: 83 }]
        : bulk(ids);
      const { tokens, tokenMarkets } = await cg.fetchAssetMetadata();
      expect(tokenMarkets['token:sol:' + mint]).to.deep.equal(market);
      expect(contract.args).to.deep.equal([['/api/v3/coins/solana/contract/' + mint]]);
      expect(tokens['token:sol:' + mint]).to.deep.equal({
        marketId: market.id, marketCapUsd: 100, isStableCoin: true, isRehypothecated: true
      });
      expect(calls.filter(u => u.searchParams.get('ids')?.includes('bridged-usdc'))).to.have.length(1);
    });

    it('skips a case-mismatched Solana contract in both public metadata and private alert mappings', async () => {
      lists({ 'cgTokenList:solana': [{ address: differentMint }] });
      contract.returns({ statusCode: 200, body: solanaUsdc });
      const { tokens, tokenMarkets } = await cg.fetchAssetMetadata();
      expect(contract.args).to.deep.equal([['/api/v3/coins/solana/contract/' + differentMint]]);
      expect(tokens).not.to.have.property('token:sol:' + differentMint);
      expect(tokenMarkets).not.to.have.property('token:sol:' + differentMint);
      expect(tokenMarkets['token:sol:' + sol]).to.deep.equal(usdc);
    });

    it('skips missing or malformed lists, invalid addresses, ambiguous keys and native Arc USDC', async () => {
      coins = [...coinList, { id: 'conflict', platforms: { ethereum: eth } }];
      lists({
        'cgTokenList:ethereum': [null, {}, { address: 5 }, { address: 'bad' }, { address: eth }],
        'cgTokenList:base': { address: alias },
        'cgTokenList:arc': [{ address: Constants.ARC.USDC_CONTRACT_ADDRESS }]
      });
      const { tokens, tokenMarkets } = await cg.fetchAssetMetadata();
      expect(tokens).not.to.have.property('token:eth:' + eth.toLowerCase());
      expect(tokenMarkets).not.to.have.property('token:eth:' + eth.toLowerCase());
      expect(tokenMarkets).not.to.have.property('token:arc:' + Constants.ARC.USDC_CONTRACT_ADDRESS);
      expect(contract.called).to.equal(false);
      expect(calls).to.have.length(4);
    });

    it('continues after cache errors, rejected contracts and mismatched platforms', async () => {
      const addresses = [1, 2, 3, 4, 5].map(n => '0x' + String(n).repeat(40));
      const read = lists({ 'cgTokenList:ethereum': addresses.map(address => ({ address })) });
      read.withArgs('cgTokenList:arbitrum-one').callsArgWith(2, new Error('cache unavailable'));
      contract.onCall(0).returns({ statusCode: 404 });
      contract.onCall(1).returns({ statusCode: 503 });
      contract.onCall(2).returns({ statusCode: 200, body: { id: 'other', asset_platform_id: 'base' } });
      contract.onCall(3).returns({ statusCode: 200, body: { id: 'one,two' } });
      const { tokens } = await cg.fetchAssetMetadata();
      expect(contract.callCount).to.equal(5);
      for (const address of addresses.slice(0, 4)) expect(tokens).not.to.have.property('token:eth:' + address);
      expect(tokens['token:eth:' + addresses[4]]).to.deep.equal(tokens['token:eth:' + eth.toLowerCase()]);
      expect(calls.some(u => u.searchParams.get('ids')?.includes('one,two'))).to.equal(false);
    });

    it('caps attempts across chains at 50 per refresh, including failures', async () => {
      const entries = tokenEntries(30);
      lists({ 'cgTokenList:base': [...entries, ...entries], 'cgTokenList:ethereum': entries });
      contract.returns({ statusCode: 404 });
      for (let round = 1; round <= 2; round++) {
        const { tokens } = await cg.fetchAssetMetadata();
        expect(contract.callCount).to.equal(round * 50);
        expect(new Set(contract.args.map(([path]) => path)).size).to.equal(50);
        expect(Object.keys(tokens)).to.have.length(3);
      }
    });

    it('stops all optional requests on a 429 and keeps already resolved contracts', async () => {
      const next = '0x' + 'ef'.repeat(20);
      lists({ 'cgTokenList:ethereum': [{ address: alias }, { address: next }, { address: '0x' + '11'.repeat(20) }] });
      contract.onFirstCall().returns({ statusCode: 200, body: { id: 'bridged-usdc' } });
      contract.onSecondCall().returns({ statusCode: 429 });
      const { tokens } = await cg.fetchAssetMetadata();
      expect(contract.calledTwice).to.equal(true);
      expect(calls.at(-1).pathname).to.include('/contract/');
      expect(tokens['token:eth:' + alias.toLowerCase()]).to.deep.equal(unpricedBridged);
      expect(tokens).not.to.have.property('token:eth:' + next);
      expect(tokens['token:eth:' + eth.toLowerCase()].marketCapUsd).to.equal(200);
    });

    it('keeps valid optional prices on both sides of a malformed entry in either order', async () => {
      const entries = [1, 2, 3].map(n => ({ address: '0x' + String(n).repeat(40) }));
      const ids = ['first', 'bridged-usdc', 'last'];
      contract.callsFake(path => ({
        statusCode: 200,
        body: { id: ids[entries.findIndex(entry => path.endsWith(entry.address))] }
      }));
      const bulk = marketRows;
      marketRows = batch => batch.includes('first')
        ? [{ id: 'first', market_cap: 11 }, null, { id: 'last', market_cap: 33 }]
        : bulk(batch);
      for (const order of [entries, [...entries].reverse()]) {
        lists({ 'cgTokenList:ethereum': order });
        const { tokens } = await cg.fetchAssetMetadata();
        const markets = entries.map(({ address }) => tokens['token:eth:' + address]);
        expect(markets[1]).to.deep.equal(unpricedBridged);
        expect(markets.map(m => m.marketCapUsd)).to.deep.equal([11, null, 33]);
      }
    });

    it('keeps the bulk prices when pricing additional IDs fails', async () => {
      lists({ 'cgTokenList:ethereum': [{ address: alias }], 'cgTokenList:base': [{ address: alias }] });
      contract.returns({ statusCode: 200, body: { id: 'bridged-usdc' } });
      const bulk = marketRows;
      marketRows = ids => ids.includes('bridged-usdc') ? {} : bulk(ids);
      const { tokens } = await cg.fetchAssetMetadata();
      expect(calls.filter(u => u.searchParams.has('ids'))).to.have.length(2);
      expect(calls.at(-1).searchParams.get('ids')).to.equal('bridged-usdc');
      expect(tokens['token:eth:' + eth.toLowerCase()].marketCapUsd).to.equal(200);
      for (const chain of ['eth', 'base']) {
        expect(tokens[`token:${chain}:${alias.toLowerCase()}`]).to.deep.equal(unpricedBridged);
      }
    });

    it('paces direct lookups alongside other keyless requests', async () => {
      delete config.coinGecko.apiKey;
      lists({ 'cgTokenList:ethereum': [{ address: alias }, { address: '0x' + 'ef'.repeat(20) }] });
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout'] });
      const pending = cg.fetchAssetMetadata();
      for (let i = 1; i <= 5; i++) {
        await new Promise(resolve => setImmediate(resolve));
        clock.tick(14_999);
        expect(calls).to.have.length(i);
        clock.tick(1);
      }
      await pending;
      expect(calls).to.have.length(6);
      expect(contract.callCount).to.equal(2);
    });
  });

  it('uses exact chain and address keys, shares caps by market ID and keeps same-symbol assets separate', async () => {
    const { native, tokens, tokenMarkets } = await cg.fetchAssetMetadata();
    expect(tokenMarkets).to.deep.equal({
      ['token:eth:' + eth.toLowerCase()]: usdc,
      ['token:sol:' + sol]: usdc,
      ['token:base:' + eth.toLowerCase()]: { id: 'other', name: 'Other', symbol: 'usdc' }
    });
    expect(native['native:btc']).to.deep.equal({ marketId: 'bitcoin', marketCapUsd: 100, isStableCoin: false });
    expect(native['native:arc']).to.deep.equal({ marketId: usdc.id, marketCapUsd: 200, isStableCoin: true });
    expect(tokens).to.deep.equal({
      ['token:eth:' + eth.toLowerCase()]: native['native:arc'],
      ['token:sol:' + sol]: native['native:arc'],
      ['token:base:' + eth.toLowerCase()]: { marketId: 'other', marketCapUsd: 100, isStableCoin: false }
    });
    expect(calls).to.have.length(4);
    expect(calls[3].searchParams.get('ids').split(',').filter(id => id === 'usd-coin')).to.have.length(1);
  });

  it('classifies out-of-order market rows by ID and shares each result across chains', async () => {
    coins = [
      { id: 'staked-ether', platforms: { ethereum: eth, 'arbitrum-one': eth } },
      { id: 'chainlink', platforms: { base: eth } }
    ];
    marketRows = () => [
      { id: 'chainlink', market_cap: 10, market_cap_rank: 16, market_cap_rank_with_rehypothecated: 19 },
      { id: 'staked-ether', market_cap: 20, market_cap_rank: null, market_cap_rank_with_rehypothecated: 11 },
      { id: 'ethereum', market_cap: 100, market_cap_rank: 2, market_cap_rank_with_rehypothecated: 2 }
    ];
    const { native, tokens } = await cg.fetchAssetMetadata();
    expect(native['native:eth']).to.deep.equal({
      marketId: 'ethereum', marketCapUsd: 100, isStableCoin: false, isRehypothecated: false
    });
    expect(tokens['token:base:' + eth.toLowerCase()]).to.deep.equal({
      marketId: 'chainlink', marketCapUsd: 10, isStableCoin: false, isRehypothecated: false
    });
    for (const chain of ['eth', 'arb']) {
      expect(tokens[`token:${chain}:${eth.toLowerCase()}`]).to.deep.equal({
        marketId: 'staked-ether', marketCapUsd: 20, isStableCoin: false, isRehypothecated: true
      });
    }
    expect(calls).to.have.length(4);
  });

  it('omits unknown classifications while retaining the available cap and stablecoin flag', async () => {
    marketRows = () => [
      { id: 'usd-coin', market_cap: 0, market_cap_rank: null, market_cap_rank_with_rehypothecated: null },
      { id: 'bitcoin', market_cap: 100, market_cap_rank_with_rehypothecated: 1 },
      { id: 'ethereum', market_cap_rank: null, market_cap_rank_with_rehypothecated: 0 },
      { id: 'solana', market_cap_rank: '7', market_cap_rank_with_rehypothecated: 7 },
      { id: 'litecoin', market_cap_rank: null, market_cap_rank_with_rehypothecated: 2.5 },
      { id: 'ripple', market_cap_rank: -1 }
    ];
    const { native, tokens } = await cg.fetchAssetMetadata();
    for (const asset of [...Object.values(native), ...Object.values(tokens)]) {
      expect(asset).not.to.have.property('isRehypothecated');
    }
    expect(tokens['token:sol:' + sol]).to.deep.equal({ marketId: usdc.id, marketCapUsd: 0, isStableCoin: true });
    expect(native['native:btc'].marketCapUsd).to.equal(100);
    expect(tokens['token:base:' + eth.toLowerCase()].marketCapUsd).to.equal(null);
  });

  it('classifies bridged contracts by ID and allows one market in both categories', async () => {
    coins = [...coinList, { id: 'bridged-usdc', symbol: 'usdc', platforms: { 'polygon-pos': eth, 'arbitrum-one': eth } }];
    bridged = [[{ id: 'bridged-usdc' }, { id: 'usd-coin' }]];
    const { native, tokens } = await cg.fetchAssetMetadata();
    expect(tokens['token:matic:' + eth.toLowerCase()]).to.deep.equal({
      marketId: 'bridged-usdc', marketCapUsd: 100, isStableCoin: true
    });
    expect(tokens['token:arb:' + eth.toLowerCase()]).to.deep.equal(tokens['token:matic:' + eth.toLowerCase()]);
    expect(native['native:arc'].isStableCoin).to.equal(true);
    expect(tokens['token:base:' + eth.toLowerCase()].isStableCoin).to.equal(false);
  });

  it('paginates both categories independently in ID order', async () => {
    const page = Array.from({ length: 250 }, (_, i) => ({ id: 'asset-' + String(i).padStart(3, '0') }));
    stables = [page, [{ id: 'usd-coin' }]];
    bridged = [page, [{ id: 'other' }]];
    const { native, tokens } = await cg.fetchAssetMetadata();
    const requests = calls.filter(url => url.searchParams.has('category')).map(url => url.searchParams);
    expect(requests.map(params => [params.get('category'), params.get('page'), params.get('order')])).to.deep.equal([
      ['stablecoins', '1', 'id_asc'], ['stablecoins', '2', 'id_asc'],
      ['bridged-stablecoins', '1', 'id_asc'], ['bridged-stablecoins', '2', 'id_asc']
    ]);
    expect(native['native:arc'].isStableCoin).to.equal(true);
    expect(tokens['token:base:' + eth.toLowerCase()].isStableCoin).to.equal(true);
  });

  it('paces both categories and preserves unknown caps without a Pro key', async () => {
    delete config.coinGecko.apiKey;
    stables = [Array.from({ length: 250 }, (_, i) => ({ id: 'asset-' + i })), [{ id: 'other' }]];
    marketRows = () => [{ id: 'bitcoin', market_cap: 123 }, { id: 'other', market_cap: null }];
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout'] });
    const pending = cg.fetchAssetMetadata();
    for (let i = 1; i <= 4; i++) {
      await new Promise(resolve => setImmediate(resolve));
      clock.tick(14_999);
      expect(calls).to.have.length(i);
      clock.tick(1);
    }
    const { native, tokens } = await pending;
    expect(tokens['token:base:' + eth.toLowerCase()]).to.deep.equal({ marketId: 'other', marketCapUsd: null, isStableCoin: true });
    expect(native['native:eth']).to.deep.equal({ marketId: 'ethereum', marketCapUsd: null, isStableCoin: false });
    expect(calls).to.have.length(5);
  });

  it('ignores malformed and conflicting contracts without guessing which asset should win', async () => {
    coins = [...coinList, { id: 'conflict', platforms: { ethereum: eth.toLowerCase() } },
      { id: 'broken', platforms: { base: 'bad', solana: '0x1234' } }, {}, null];
    const { tokens } = await cg.fetchAssetMetadata();
    expect(Object.keys(tokens)).to.have.members(['token:base:' + eth.toLowerCase(), 'token:sol:' + sol]);
  });

  it('fetches caps and both ranks for every batch, bounded by 250 IDs and encoded length', async () => {
    coins = Array.from({ length: 850 }, (_, i) => ({
      id: i < 600 ? 't' + i : 'token-' + 'x'.repeat(50) + i,
      platforms: { ethereum: '0x' + (i + 1).toString(16).padStart(40, '0') }
    }));
    marketRows = ids => ids.map(id => ({
      id, market_cap: id.startsWith('token-') ? null : 10,
      market_cap_rank: null, market_cap_rank_with_rehypothecated: 500
    })).reverse();
    const { tokens } = await cg.fetchAssetMetadata();
    const batches = calls.filter(url => url.searchParams.has('ids'));
    expect(batches.length).to.be.greaterThan(2);
    expect(batches[0].searchParams.get('ids').split(',')).to.have.length(250);
    expect(batches.flatMap(url => url.searchParams.get('ids').split(','))).to.have.length(coins.length + 9);
    for (const url of batches) {
      expect(url.searchParams.get('ids').split(',').length).to.be.at.most(250);
      expect(url.href.length).to.be.lessThan(6500);
    }
    expect(Object.keys(tokens)).to.have.length(coins.length);
    expect(Object.values(tokens).every(market => market.isRehypothecated === true)).to.equal(true);
    expect(tokens['token:eth:' + coins[849].platforms.ethereum].marketCapUsd).to.equal(null);
  });

  it('preserves an unpriced asset as null in both a populated batch and a single-ID final batch', async () => {
    // Nine built-in IDs and 242 short token IDs leave a single token in the second batch.
    const assets = Array.from({ length: 242 }, (_, i) => ({
      id: 't' + i, platforms: { ethereum: '0x' + (i + 1).toString(16).padStart(40, '0') }
    }));
    const unpriced = assets[assets.length - 1];
    marketRows = ids => ids.map(id => id === unpriced.id ? { id } : { id, market_cap: 10 });
    for (const list of [assets.slice().reverse(), assets]) {
      coins = list;
      const { tokens } = await cg.fetchAssetMetadata();
      expect(tokens['token:eth:' + unpriced.platforms.ethereum]).to.deep.equal({
        marketId: unpriced.id, marketCapUsd: null, isStableCoin: false
      });
    }
    expect(calls[calls.length - 1].searchParams.get('ids')).to.equal(unpriced.id);
  });

  it('rejects empty or malformed discovery and market responses', async () => {
    const failed = () => cg.fetchAssetMetadata().then(() => false, () => true);
    coins = [];
    expect(await failed()).to.equal(true);
    coins = coinList;
    stables = [[]];
    expect(await failed()).to.equal(true);
    stables = [[{ id: 'usd-coin' }]];
    for (const response of [null, [], {}, [{ id: 'unrelated' }], [{ id: 'bitcoin' }, null], [{ id: 'bitcoin' }, { id: 'bitcoin' }]]) {
      marketRows = () => response;
      expect(await failed()).to.equal(true);
    }
  });

  for (const category of ['stablecoins', 'bridged-stablecoins']) {
    it(`rejects partially overlapping pages within ${category} before requesting prices`, async () => {
      const page = Array.from({ length: 250 }, (_, i) => ({ id: 'stable-' + String(i).padStart(3, '0') }));
      const pages = [page, [page[249], { id: 'stable-250' }]];
      if (category === 'stablecoins') stables = pages;
      else bridged = pages;
      const err = await cg.fetchAssetMetadata().catch(error => error);
      expect(err).to.be.instanceOf(Error);
      expect(calls.some(url => url.searchParams.has('ids'))).to.equal(false);
    });
  }

  it('stops when the provider repeats the same full category page', async () => {
    const page = Array.from({ length: 250 }, (_, i) => ({ id: 'stable-' + i }));
    stables = [page, page];
    const err = await cg.fetchAssetMetadata().catch(error => error);
    expect(err).to.be.instanceOf(Error);
    expect(calls).to.have.length(3);
  });
});

describe('Asset metadata API and refresh (Mongo)', function() {
  this.timeout(10000);
  let client: MongoClient;
  let storage: Storage;
  let app: express.Express;
  let clock;
  const now = 1800000000000;
  const hour = 60 * 60 * 1000;
  const path = '/bws/api/v1/assetmetadata/';
  const snapshot = {
    native: { 'native:btc': { marketCapUsd: 123, isStableCoin: false } },
    tokens: { ['token:sol:' + sol]: { marketCapUsd: null, isStableCoin: true } },
    tokenMarkets: { ['token:sol:' + sol]: usdc }
  };

  before(async () => {
    expect(testConfig.mongoDb.dbname).to.equal('bws_test');
    client = await MongoClient.connect(testConfig.mongoDb.uri, { useUnifiedTopology: true, serverSelectionTimeoutMS: 5000 });
    storage = new Storage({ db: client.db('bws_test') });
    const router = express.Router();
    const returnError = error.returnError.bind(error);
    registerServiceRoutes(router, {
      ...createRouteHelpers(returnError), returnError, getServer: () => ({ storage } as any),
      transakOtpLimiter: (_req, _res, next) => next()
    });
    app = express();
    app.use('/bws/api', router);
  });

  beforeEach(async () => {
    await storage.db.collection(Storage.collections.CACHE).deleteOne({ _id: 'assetMetadata:v1' });
    clock = sinon.useFakeTimers({ now, toFake: ['Date'] });
    sinon.stub(logger, 'info');
    sinon.stub(logger, 'error');
    sinon.stub(logger, 'warn');
  });
  afterEach(() => { sinon.restore(); clock.restore(); });
  after(async () => { if (client) await client.close(); });

  it('returns an uncached 503 on cold reads without triggering any provider work', async () => {
    const fetch = sinon.stub(CoinGeckoService.prototype, 'fetchAssetMetadata');
    const result = await supertest(app).get(path).expect('Cache-Control', 'no-store').expect('Retry-After', '60').expect(503);
    expect(result.body.code).to.equal('ASSET_METADATA_UNAVAILABLE');
    expect(fetch.called).to.equal(false);
  });

  it('returns a sanitized, uncached 503 for database read errors in every scope', async () => {
    const collection = storage.db.collection(Storage.collections.CACHE);
    const failure = Object.assign(new Error('connect ECONNREFUSED internal-db.invalid:27017'), { code: 'ECONNREFUSED' });
    sinon.stub(collection, 'findOne').rejects(failure);
    sinon.stub(storage.db, 'collection').returns(collection);
    for (const suffix of ['', '?scope=all', '?scope=native']) {
      const result = await supertest(app).get(path + suffix).expect('Cache-Control', 'no-store').expect('Retry-After', '60').expect(503);
      expect(result.body).to.deep.equal({ code: 'ASSET_METADATA_UNAVAILABLE', message: 'Asset metadata is not available yet' });
    }
    expect((logger.error as sinon.SinonStub).calledWithMatch(sinon.match.string, { code: failure.code })).to.equal(true);
  });

  it('keeps private token markets and lease fields out of every public snapshot', async () => {
    await refreshAssetMetadata(storage, { fetchAssetMetadata: async () => snapshot });
    for (const suffix of ['', '?scope=all', '?scope=native']) {
      const result = await supertest(app).get(path + suffix).expect(200);
      expect(result.headers['cache-control']).to.include('public, max-age=300');
      expect(result.body).to.deep.equal({
        updatedAt: now, assets: suffix === '?scope=native' ? snapshot.native : { ...snapshot.native, ...snapshot.tokens }
      });
    }
  });

  describe('token alerts from the metadata snapshot', () => {
    let previous;
    let cg: CoinGeckoService;
    let get: sinon.SinonStub;
    const owner = 'asset-metadata-test';
    const query = { chain: 'eth', tokenAddress: eth.slice(2).toLowerCase() };
    const assetKey = 'token:eth:' + eth.toLowerCase();
    const direct = { id: 'direct', name: 'Resolved directly', symbol: 'dl', asset_platform_id: 'ethereum' };
    const clearOwner = async () => {
      await storage.db.collection(Storage.collections.PRICE_ALERT_RULES).deleteMany({ alertSetId: owner });
      await storage.db.collection(Storage.collections.PRICE_ALERT_REGISTRATIONS).deleteOne({ _id: owner });
    };

    beforeEach(async () => {
      previous = config.coinGecko;
      config.coinGecko = { api: 'https://provider.invalid/api', apiKey: 'test-key' };
      cg = new CoinGeckoService(storage);
      get = sinon.stub().callsFake((url, opts, cb) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/coins/list')) return cb(null, { statusCode: 200, body: coinList });
        if (path.endsWith('/coins/markets')) return cb(null, { statusCode: 200, body: [{ id: usdc.id }] });
        cb(null, { statusCode: 429 });
      });
      cg.request = { get };
      await clearOwner();
    });
    afterEach(async () => {
      config.coinGecko = previous;
      await clearOwner();
    });

    it('publishes marketId in both scopes after refreshing a legacy snapshot, even without market caps', async () => {
      const cache = storage.db.collection(Storage.collections.CACHE);
      await cache.insertOne({ _id: 'assetMetadata:v1', ...snapshot, updatedAt: now - 1, refreshAfter: now });
      const legacy = await supertest(app).get(path).expect(200);
      expect(legacy.body.assets).to.deep.equal({ ...snapshot.native, ...snapshot.tokens });

      await refreshAssetMetadata(storage, cg);
      const native = (await supertest(app).get(path + '?scope=native').expect(200)).body.assets;
      expect(native['native:btc']).to.deep.equal({ marketId: 'bitcoin', marketCapUsd: null, isStableCoin: false });
      expect(native['native:arc']).to.deep.equal({ marketId: 'usd-coin', marketCapUsd: null, isStableCoin: true });
      expect(Object.keys(native).every(key => key.startsWith('native:'))).to.equal(true);
      for (const suffix of ['', '?scope=all']) {
        const { body } = await supertest(app).get(path + suffix).expect(200);
        expect(body).to.deep.equal({
          updatedAt: now,
          assets: {
            ...native,
            [assetKey]: native['native:arc'],
            ['token:sol:' + sol]: native['native:arc'],
            ['token:base:' + eth.toLowerCase()]: { marketId: 'other', marketCapUsd: null, isStableCoin: false }
          }
        });
      }
      expect(get.callCount).to.equal(4);
    });

    it('publishes both classifications in the appropriate scopes and omits unknown values after a refresh', async () => {
      get.onCall(3).callsArgWith(2, null, { statusCode: 200, body: [
        { id: 'bitcoin', market_cap: 123, market_cap_rank: 1, market_cap_rank_with_rehypothecated: 1 },
        { id: 'other', market_cap: 42, market_cap_rank: null, market_cap_rank_with_rehypothecated: 12 },
        { id: 'usd-coin', market_cap: 0, market_cap_rank: null, market_cap_rank_with_rehypothecated: null }
      ] });
      await refreshAssetMetadata(storage, cg);
      for (const suffix of ['', '?scope=all', '?scope=native']) {
        const { body: { assets } } = await supertest(app).get(path + suffix).expect(200);
        expect(assets['native:btc']).to.deep.equal({
          marketId: 'bitcoin', marketCapUsd: 123, isStableCoin: false, isRehypothecated: false
        });
        expect(assets['native:arc']).not.to.have.property('isRehypothecated');
        const key = 'token:base:' + eth.toLowerCase();
        if (suffix === '?scope=native') expect(assets).not.to.have.property(key);
        else expect(assets[key]).to.deep.equal({
          marketId: 'other', marketCapUsd: 42, isStableCoin: false, isRehypothecated: true
        });
      }
      expect(get.callCount).to.equal(4);
    });

    it('creates a new rule from a refreshed contract without a provider request, even with an unknown cap', async () => {
      await refreshAssetMetadata(storage, cg);
      get.resetHistory();
      const service = new PriceAlertService(storage.priceAlerts, cg, priceAlertOptions());
      await service.register(owner, { externalUserId: 'fixture', pushEnabled: false, priceAlertsEnabled: false });
      const saved = await service.save(owner, { ...query, coin: 'UsDc' }, { thresholdPct: 5, code: 'USD' });
      expect(saved).to.deep.equal({
        assetKey, chain: 'eth', tokenAddress: eth.toLowerCase(), name: usdc.name, symbol: 'USDC', thresholdPct: 5, code: 'USD'
      });
      expect((await storage.priceAlerts.getRule(owner, assetKey)).providerId).to.equal(usdc.id);
      expect(get.called).to.equal(false);
    });

    it('uses exact chain and case-sensitive mint keys and validates an explicitly supplied ticker', async () => {
      await refreshAssetMetadata(storage, cg);
      get.resetHistory();
      expect((await cg.resolvePriceAlertAsset({ ...query, chain: 'base' })).providerId).to.equal('other');
      expect((await cg.resolvePriceAlertAsset({ chain: 'sol', tokenAddress: sol })).providerId).to.equal(usdc.id);
      const mismatch = await cg.resolvePriceAlertAsset({ ...query, coin: 'DAI' }).catch(err => err);
      expect(mismatch.statusCode).to.equal(400);
      expect(mismatch.message).to.equal('tokenAddress does not match coin');
      expect(get.called).to.equal(false);
      const miss = await cg.resolvePriceAlertAsset({ chain: 'sol', tokenAddress: differentMint }).catch(err => err);
      expect(miss.statusCode).to.equal(429);
      expect(get.firstCall.args[0]).to.include('/solana/contract/' + differentMint);
    });

    it('rejects a successful lookup for a different Solana mint before saving an alert', async () => {
      get.reset();
      get.callsArgWith(2, null, { statusCode: 200, body: solanaUsdc });
      const service = new PriceAlertService(storage.priceAlerts, cg, priceAlertOptions());
      await service.register(owner, { externalUserId: 'fixture', pushEnabled: false, priceAlertsEnabled: false });
      const save = (tokenAddress: string) => service.save(owner, { chain: 'sol', tokenAddress }, { thresholdPct: 5, code: 'USD' });
      const err = await save(differentMint).catch(error => error);
      expect(err.statusCode).to.equal(400);
      expect(await storage.priceAlerts.getRule(owner, 'token:sol:' + differentMint)).to.equal(null);
      expect((await save(sol)).assetKey).to.equal('token:sol:' + sol);
    });

    it('rejects missing or conflicting Solana mints even when the top-level address matches', async () => {
      for (const body of [
        { ...usdc, asset_platform_id: 'solana' },
        { ...solanaUsdc, platforms: { solana: differentMint } },
        { ...solanaUsdc, detail_platforms: { solana: { contract_address: differentMint } } }
      ]) {
        get.reset();
        get.callsArgWith(2, null, { statusCode: 200, body: { ...body, contract_address: sol } });
        const err = await cg.resolvePriceAlertAsset({ chain: 'sol', tokenAddress: sol }).catch(error => error);
        expect(err.statusCode).to.equal(400);
      }
    });

    it('falls back on a cold or legacy snapshot and on incomplete metadata', async () => {
      get.reset();
      get.callsArgWith(2, null, { statusCode: 200, body: direct });
      const cache = storage.db.collection(Storage.collections.CACHE);
      expect((await cg.resolvePriceAlertAsset(query)).providerId).to.equal('direct');
      await cache.insertOne({ _id: 'assetMetadata:v1', updatedAt: now, tokens: snapshot.tokens, native: snapshot.native });
      expect((await cg.resolvePriceAlertAsset(query)).providerId).to.equal('direct');
      const entries = [{}, { ...usdc, id: '' }, { ...usdc, id: 'a,b' }, { ...usdc, name: ' ' }, { ...usdc, symbol: null }, null];
      for (const entry of entries) {
        await cache.updateOne({ _id: 'assetMetadata:v1' }, { $set: { tokenMarkets: { [assetKey]: entry }, tokenMarketsUpdatedAt: now } });
        expect((await cg.resolvePriceAlertAsset(query)).providerId).to.equal('direct');
      }
      expect(get.callCount).to.equal(entries.length + 2);
      expect(get.firstCall.args[0]).to.include('/ethereum/contract/' + eth.toLowerCase());
    });

    it('uses a direct lookup when the bulk list has an empty symbol or conflicting IDs', async () => {
      const list = [
        ...coinList, { ...usdc, id: 'different', platforms: { ethereum: eth } },
        { ...usdc, symbol: '', id: 'missing-symbol', platforms: { 'polygon-pos': eth } }
      ];
      get.onFirstCall().callsArgWith(2, null, { statusCode: 200, body: list });
      await refreshAssetMetadata(storage, cg);
      get.reset();
      get.callsArgWith(2, null, { statusCode: 200, body: { id: direct.id, name: direct.name, symbol: direct.symbol } });
      for (const chain of ['eth', 'matic']) {
        expect((await cg.resolvePriceAlertAsset({ ...query, chain })).providerId).to.equal(direct.id);
      }
      expect(get.callCount).to.equal(2);
    });

    it('falls back for mappings without a publication timestamp or with a future timestamp', async () => {
      get.reset();
      get.callsArgWith(2, null, { statusCode: 200, body: direct });
      const cache = storage.db.collection(Storage.collections.CACHE);
      await cache.insertOne({ _id: 'assetMetadata:v1', updatedAt: now, tokenMarkets: { [assetKey]: usdc } });
      expect((await cg.resolvePriceAlertAsset(query)).providerId).to.equal(direct.id);
      await cache.updateOne({ _id: 'assetMetadata:v1' }, { $set: { updatedAt: now + 1, tokenMarketsUpdatedAt: now + 1 } });
      expect((await cg.resolvePriceAlertAsset(query)).providerId).to.equal(direct.id);
      expect(get.callCount).to.equal(2);
    });

    for (const age of [23 * hour + 15 * 60 * 1000, 24 * hour]) {
      it(`ignores a mapping when an older worker replaces only public metadata after ${age / hour} hours`, async () => {
        await refreshAssetMetadata(storage, cg);
        clock.tick(age);
        // The old publisher removes the contract but leaves the previous private mapping in MongoDB.
        await storage.db.collection(Storage.collections.CACHE).updateOne({ _id: 'assetMetadata:v1' }, {
          $set: { native: snapshot.native, tokens: snapshot.tokens, updatedAt: Date.now(), refreshAfter: Date.now() + 24 * hour }
        });
        const published = await readAssetMetadata(storage, false);
        expect(published.updatedAt).to.equal(Date.now());
        expect(published.assets).not.to.have.property(assetKey);
        get.reset();
        get.callsArgWith(2, null, { statusCode: 200, body: direct });
        const service = new PriceAlertService(storage.priceAlerts, cg, priceAlertOptions());
        await service.register(owner, { externalUserId: 'fixture', pushEnabled: false, priceAlertsEnabled: false });
        await service.save(owner, query, { thresholdPct: 5, code: 'USD' });
        expect((await storage.priceAlerts.getRule(owner, assetKey)).providerId).to.equal(direct.id);
        expect(get.calledOnce).to.equal(true);
      });
    }

    it('keeps mappings usable during early refresh and across the previous 24-hour expiry', async () => {
      await refreshAssetMetadata(storage, cg);
      get.resetHistory();
      clock.tick(23 * hour + 15 * 60 * 1000);
      await refreshAssetMetadata(storage, { fetchAssetMetadata: async () => {
        clock.tick(15 * 60 * 1000);
        expect((await cg.resolvePriceAlertAsset(query)).providerId).to.equal(usdc.id);
        return { ...snapshot, tokenMarkets: { [assetKey]: { ...usdc, id: 'replacement' } } };
      } });
      clock.setSystemTime(now + 24 * hour);
      expect((await cg.resolvePriceAlertAsset(query)).providerId).to.equal('replacement');
      expect(get.called).to.equal(false);
    });

    it('keeps mappings until 24 hours after publication if the early refresh fails', async () => {
      await refreshAssetMetadata(storage, cg);
      get.reset();
      get.callsArgWith(2, null, { statusCode: 200, body: direct });
      clock.tick(23 * hour);
      const failed = await refreshAssetMetadata(storage, {
        fetchAssetMetadata: async () => { throw new Error('offline'); }
      }).catch(error => error);
      expect(failed.message).to.equal('offline');
      clock.tick(hour - 1);
      expect((await cg.resolvePriceAlertAsset(query)).providerId).to.equal(usdc.id);
      clock.tick(1);
      expect((await cg.resolvePriceAlertAsset(query)).providerId).to.equal('direct');
      await refreshAssetMetadata(storage, { fetchAssetMetadata: async () => snapshot });
      expect((await cg.resolvePriceAlertAsset(query)).providerId).to.equal('direct');
      expect(get.callCount).to.equal(2);
    });
  });

  it('rejects invalid, empty and repeated scope parameters without caching the response', async () => {
    for (const query of ['?scope=eth', '?scope=', '?scope=all&scope=native']) {
      const response = await supertest(app).get(path + query).expect('Cache-Control', 'no-store').expect(400);
      expect(response.body.code).to.equal('BADREQUEST');
    }
  });

  it('allows one refresh across competing services on startup and at the 23-hour boundary', async () => {
    const fetchAssetMetadata = sinon.stub().resolves(snapshot);
    const race = () => Promise.all(Array.from({ length: 6 }, () =>
      refreshAssetMetadata(new Storage({ db: storage.db }), { fetchAssetMetadata })));
    await race();
    expect(fetchAssetMetadata.callCount).to.equal(1);
    clock.tick(23 * hour - 1);
    await race();
    expect(fetchAssetMetadata.callCount).to.equal(1);
    clock.tick(1);
    await race();
    expect(fetchAssetMetadata.callCount).to.equal(2);
  });

  it('checks on startup and retries in the background after a failed first fetch', async () => {
    const fetch = sinon.stub(CoinGeckoService.prototype, 'fetchAssetMetadata');
    fetch.onFirstCall().rejects(new Error('provider offline'));
    fetch.onSecondCall().resolves(snapshot);
    const warned = new Promise<void>(resolve => {
      (logger.warn as sinon.SinonStub).callsFake(() => resolve());
    });
    const interval = sinon.spy(global, 'setInterval');
    const timer = startAssetMetadataRefresh(storage, new CoinGeckoService(storage));
    try {
      await warned;
      expect(await readAssetMetadata(storage, true)).to.equal(null);
      expect(fetch.calledOnce).to.equal(true);
      const [tick, delay] = interval.firstCall.args;
      expect(delay).to.equal(15 * 60 * 1000);
      clock.tick(delay);
      await tick();
      expect(fetch.calledOnce).to.equal(true);
      clock.tick(45 * 60 * 1000);
      await tick();
      expect(fetch.calledTwice).to.equal(true);
      expect((await readAssetMetadata(storage, true)).assets).to.deep.equal(snapshot.native);
    } finally {
      clearInterval(timer);
    }
  });

  it('uses a fresh notification list after the wallet list expires and skips both once stale', async () => {
    const previous = config.coinGecko;
    config.coinGecko = { api: 'https://provider.invalid/api', apiKey: 'test-key' };
    const clear = () => Promise.all(['ethereum', 'eth'].map(key => new Promise<void>((resolve, reject) =>
      storage.clearGlobalCache('cgTokenList:' + key, err => err ? reject(err) : resolve()))));
    try {
      await clear();
      const alias = '0x' + 'ef'.repeat(20);
      const cg = new CoinGeckoService(storage);
      const requests: string[] = [];
      const responses = {
        '/api/v3/token_lists/ethereum/all.json': { tokens: [{ address: alias }] },
        '/api/v3/coins/list': coinList,
        '/api/v3/coins/markets': [{ id: 'usd-coin', market_cap: 123 }],
        ['/api/v3/coins/ethereum/contract/' + alias]: usdc
      };
      cg.request = { get(url, opts, cb) {
        const key = new URL(url).pathname;
        requests.push(key);
        cb(null, { statusCode: 200, body: responses[key] });
      } };
      await cg.coinGeckoGetTokens({ params: { chain: 'eth' }, query: {} });
      await refreshAssetMetadata(storage, cg);
      const { body } = await supertest(app).get(path).expect(200);
      expect(body.assets['token:eth:' + alias]).to.deep.equal({ marketId: usdc.id, marketCapUsd: 123, isStableCoin: true });
      expect((await cg.resolvePriceAlertAsset({ chain: 'eth', tokenAddress: alias })).providerId).to.equal(usdc.id);
      expect(requests.filter(key => key.includes('/contract/'))).to.have.length(1);
      clock.tick(Defaults.COIN_GECKO_CACHE_DURATION);
      await new Promise<void>((resolve, reject) =>
        storage.storeGlobalCache('cgTokenList:eth', [{ address: alias }], err => err ? reject(err) : resolve()));
      await refreshAssetMetadata(storage, cg);
      expect((await readAssetMetadata(storage, false)).assets['token:eth:' + alias]).to.deep.equal(body.assets['token:eth:' + alias]);
      clock.tick(Defaults.COIN_GECKO_CACHE_DURATION);
      await refreshAssetMetadata(storage, cg);
      expect((await readAssetMetadata(storage, false)).assets).not.to.have.property('token:eth:' + alias);
      expect(requests.filter(key => key.includes('/token_lists/'))).to.have.length(1);
      expect(requests.filter(key => key.includes('/contract/'))).to.have.length(2);
    } finally {
      config.coinGecko = previous;
      await clear();
    }
  });

  it('preserves the cached snapshot when bridged stablecoin pages overlap', async () => {
    await refreshAssetMetadata(storage, { fetchAssetMetadata: async () => snapshot });
    clock.tick(Defaults.COIN_GECKO_CACHE_DURATION);
    const previous = config.coinGecko;
    config.coinGecko = { api: 'https://provider.invalid/api', apiKey: 'test-key' };
    try {
      const cg = new CoinGeckoService(storage);
      const page = Array.from({ length: 250 }, (_, i) => ({ id: 'asset-' + String(i).padStart(3, '0') }));
      const get = sinon.stub();
      get.onCall(0).callsArgWith(2, null, { statusCode: 200, body: coinList });
      get.onCall(1).callsArgWith(2, null, { statusCode: 200, body: [{ id: 'usd-coin' }] });
      get.onCall(2).callsArgWith(2, null, { statusCode: 200, body: page });
      get.onCall(3).callsArgWith(2, null, { statusCode: 200, body: [page[249], { id: 'other' }] });
      cg.request = { get };
      const err = await refreshAssetMetadata(storage, cg).catch(error => error);
      expect(err.message).to.include('bridged-stablecoins');
      expect((await supertest(app).get(path).expect(200)).body).to.deep.equal({
        updatedAt: now, assets: { ...snapshot.native, ...snapshot.tokens }
      });
    } finally { config.coinGecko = previous; }
  });

  it('never publishes the first part of a refresh if a later price batch fails', async () => {
    const prior = { updatedAt: now, assets: { ...snapshot.native, ...snapshot.tokens } };
    await refreshAssetMetadata(storage, { fetchAssetMetadata: async () => snapshot });
    clock.tick(Defaults.COIN_GECKO_CACHE_DURATION);
    const previous = config.coinGecko;
    config.coinGecko = { api: 'https://provider.invalid/api', apiKey: 'test-key' };
    try {
      const cg = new CoinGeckoService(storage);
      const list = Array.from({ length: 540 }, (_, i) => ({
        id: 't' + i, platforms: { ethereum: '0x' + (i + 1).toString(16).padStart(40, '0') }
      }));
      const get = sinon.stub();
      get.onCall(0).callsArgWith(2, null, { statusCode: 200, body: list });
      get.onCall(1).callsArgWith(2, null, { statusCode: 200, body: [{ id: 'usd-coin' }] });
      get.onCall(2).callsArgWith(2, null, { statusCode: 200, body: [{ id: 'bridged-usdc' }] });
      get.onCall(3).callsArgWith(2, null, { statusCode: 200, body: [{ id: 'bitcoin', market_cap: 999 }] });
      get.onCall(4).callsArgWith(2, null, { statusCode: 429 });
      cg.request = { get };
      const err = await refreshAssetMetadata(storage, cg).catch(error => error);
      expect(err.statusCode).to.equal(429);
      expect(get.callCount).to.equal(5);
      expect(await readAssetMetadata(storage, false)).to.deep.equal(prior);
    } finally { config.coinGecko = previous; }
  });

  it('continues serving the last complete snapshot during a refresh and after an upstream failure', async () => {
    const prior = { updatedAt: now, assets: { ...snapshot.native, ...snapshot.tokens } };
    await refreshAssetMetadata(storage, { fetchAssetMetadata: async () => snapshot });
    clock.tick(Defaults.COIN_GECKO_CACHE_DURATION);
    let notify: () => void;
    let rejectFetch: (err: Error) => void;
    const started = new Promise<void>(resolve => { notify = resolve; });
    const pending = refreshAssetMetadata(storage, { fetchAssetMetadata: () => new Promise((_resolve, reject) => {
      rejectFetch = reject;
      notify();
    }) });
    await started;
    expect((await supertest(app).get(path).expect(200)).body).to.deep.equal(prior);
    rejectFetch(new Error('provider unavailable'));
    expect(await pending.catch(err => err)).to.be.instanceOf(Error);
    expect(await readAssetMetadata(storage, false)).to.deep.equal(prior);
    const fetchAssetMetadata = sinon.stub().resolves(snapshot);
    await refreshAssetMetadata(storage, { fetchAssetMetadata });
    expect(fetchAssetMetadata.called).to.equal(false);
    clock.tick(60 * 60 * 1000);
    await refreshAssetMetadata(storage, { fetchAssetMetadata });
    expect(fetchAssetMetadata.calledOnce).to.equal(true);
    expect((await readAssetMetadata(storage, false)).updatedAt).to.equal(Date.now());
  });

  it('prevents a late refresh from overwriting a newer snapshot', async () => {
    let finish: (result: typeof snapshot) => void;
    let notify: () => void;
    const started = new Promise<void>(resolve => { notify = resolve; });
    const pending = refreshAssetMetadata(storage, { fetchAssetMetadata: () => new Promise(resolve => {
      finish = resolve;
      notify();
    }) });
    await started;
    expect(await readAssetMetadata(storage, false)).to.equal(null);
    clock.tick(60 * 60 * 1000);
    await refreshAssetMetadata(storage, { fetchAssetMetadata: async () => snapshot });
    finish({ ...snapshot, native: { 'native:btc': { marketCapUsd: 456, isStableCoin: false } } });
    await pending;
    expect(await readAssetMetadata(storage, false)).to.deep.equal({
      updatedAt: Date.now(), assets: { ...snapshot.native, ...snapshot.tokens }
    });
  });
});
