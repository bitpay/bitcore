import { createHash } from 'crypto';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { expect } from 'chai';
import sinon from 'sinon';
import config from '../../src/config';
import { CoinGeckoService, canonicalCoinGeckoAsset } from '../../src/externalservices/coingecko';
import logger from '../../src/lib/logger';
import { PriceAlertAnalytics } from '../../src/lib/pricealerts/analytics';
import { priceAlertAnalyticsTarget, priceAlertOptions, validatePriceAlertBrazeSettings } from '../../src/lib/pricealerts/config';
import { PriceAlertDelivery, priceAlertMessage } from '../../src/lib/pricealerts/delivery';
import { PriceAlertService } from '../../src/lib/pricealerts/service';
import { readPriceObservation } from '../../src/lib/pricealerts/worker';
import { PushNotificationsService } from '../../src/lib/pushnotificationsservice';

const now = 1800000000000;
const address = '0x' + 'ab'.repeat(20);
const token = { chain: 'eth', tokenAddress: address };
const sol = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

describe('Price alert asset resolution and current prices', () => {
  let previous;
  let cg: CoinGeckoService;
  let cache;
  let get;
  beforeEach(() => {
    previous = config.coinGecko;
    config.coinGecko = { api: 'https://coingecko.invalid/api/', apiKey: 'test-pro-key' };
    cache = {
      checkAndUseGlobalCache: sinon.stub().callsFake((_key, _duration, cb) => cb(null, undefined, undefined)),
      storeGlobalCache: sinon.stub().callsFake((_key, _value, cb) => cb())
    };
    cg = new CoinGeckoService(cache as any);
    get = sinon.stub(); cg.request = { get };
    sinon.stub(logger, 'error'); sinon.stub(logger, 'warn');
  });
  afterEach(() => { config.coinGecko = previous; sinon.restore(); });
  it('reuses native selectors, aliases and address validation', () => {
    expect(canonicalCoinGeckoAsset({ coin: 'BTC' })).to.deep.equal({ assetKey: 'native:btc', coin: 'btc' });
    expect(canonicalCoinGeckoAsset({ coin: 'arc' }).assetKey).to.equal('native:arc');
    const polygon = canonicalCoinGeckoAsset({ chain: 'pol', tokenAddress: address.toUpperCase().replace('0X', '0x') });
    expect(polygon).to.deep.equal({ assetKey: `token:matic:${address}`, chain: 'matic', tokenAddress: address });
    expect(canonicalCoinGeckoAsset({ chain: 'matic', tokenAddress: address })).to.deep.equal(polygon);
    expect(canonicalCoinGeckoAsset({ chain: 'pol', tokenAddress: address.slice(2) })).to.deep.equal(polygon);
    expect(canonicalCoinGeckoAsset(token).assetKey).not.to.equal(polygon.assetKey);
    expect(canonicalCoinGeckoAsset({ chain: 'sol', tokenAddress: sol }).tokenAddress).to.equal(sol);
    for (const query of [{}, { coin: 'unknown' }, { coin: 'btc', chain: 'eth' }, { tokenAddress: address },
      { chain: 'bad', tokenAddress: address }, { chain: 'eth', tokenAddress: 'bad' }, { chain: 'sol', tokenAddress: address }]) {
      expect(() => canonicalCoinGeckoAsset(query)).to.throw();
    }
  });
  it('takes token names/symbols from the single existing contract lookup', async () => {
    get.callsFake((_url, _opts, cb) => cb(null, { statusCode: 200, body: { id: 'usd-coin', name: 'USDC', symbol: 'usdc', asset_platform_id: 'ethereum' } }));
    const resolved = await cg.resolvePriceAlertAsset({ chain: 'eth', tokenAddress: address.slice(2), coin: 'USDC' });
    expect(resolved).to.deep.equal({ assetKey: `token:eth:${address}`, ...token, providerId: 'usd-coin', name: 'USDC', symbol: 'USDC' });
    expect(get.callCount).to.equal(1);
    expect(get.firstCall.args[0]).to.include('/v3/coins/ethereum/contract/' + address);
    try { await cg.resolvePriceAlertAsset({ ...token, coin: 'DAI' }); throw new Error('Expected mismatch'); }
    catch (err) { expect(err.message).to.equal('tokenAddress does not match coin'); }
  });
  it('checks matching snapshot timestamps in a single MongoDB 3.4-compatible token lookup', async () => {
    const assetKey = `token:eth:${address}`;
    const updatedAt = Date.now();
    const tokenMarkets = { [assetKey]: { id: 'cached', name: 'USD Coin', symbol: 'usdc' } };
    const findOne = sinon.stub().resolves({ updatedAt, tokenMarketsUpdatedAt: updatedAt, tokenMarkets });
    cache.db = { collection: () => ({ findOne }) };
    get.callsArgWith(2, null, { statusCode: 200, body: { id: 'direct', name: 'USD Coin', symbol: 'usdc' } });

    expect((await cg.resolvePriceAlertAsset(token)).providerId).to.equal('cached');
    expect(get.called).to.equal(false);
    expect(findOne.calledOnce).to.equal(true);
    const [filter, options] = findOne.firstCall.args;
    expect(filter).not.to.have.property('$expr');
    expect(options.projection).to.deep.equal({
      _id: 0, updatedAt: 1, tokenMarketsUpdatedAt: 1, [`tokenMarkets.${assetKey}`]: 1
    });

    findOne.resolves({ updatedAt, tokenMarketsUpdatedAt: updatedAt - 1, tokenMarkets });
    expect((await cg.resolvePriceAlertAsset(token)).providerId).to.equal('direct');
    expect(get.calledOnce).to.equal(true);
  });
  it('falls back if the snapshot cannot be read', async () => {
    const findOne = sinon.stub().rejects(new Error('read failed'));
    cache.db = { collection: () => ({ findOne }) };
    get.callsArgWith(2, null, { statusCode: 200, body: { id: 'usd-coin', name: 'USD Coin', symbol: 'usdc' } });
    const resolved = await cg.resolvePriceAlertAsset(token);
    expect(resolved.providerId).to.equal('usd-coin');
    expect(get.callCount).to.equal(1);
    expect(get.firstCall.args[0]).to.include('/v3/coins/ethereum/contract/' + address);
  });
  it('rejects unsupported tokens, inconsistent platforms and missing names', async () => {
    for (const body of [{}, { id: 'token', symbol: 'T', name: 'Token', asset_platform_id: 'solana' }, { id: 'token', symbol: 'T' }]) {
      get.callsFake((_url, _opts, cb) => cb(null, { statusCode: 200, body }));
      let failed = false;
      try { await cg.resolvePriceAlertAsset(token); } catch { failed = true; }
      expect(failed).to.equal(true);
    }
  });
  it('creates a COP rule with one cached native metadata lookup and no chart or description requests', async () => {
    get.callsFake((url, _opts, cb) => {
      const parsed = new URL(url);
      if (!parsed.pathname.endsWith('/markets')) return cb(new Error('History and descriptions unavailable'));
      cb(null, { statusCode: 200, body: [
        { id: 'ethereum', name: 'Ethereum', symbol: 'eth' },
        { id: 'bitcoin', name: 'Bitcoin from CoinGecko', symbol: 'btc', current_price: 100 }
      ] });
    });
    let saved;
    const storage: any = {
      getRegistration: async () => ({ priceAlertsEnabled: true }), getRule: async () => saved,
      withRuleLock: (_owner, task) => task(),
      countEnabledRules: async () => 0,
      saveRule: async (_owner, asset, thresholdPct, code) => { saved = { ...asset, thresholdPct, code }; }
    };
    const result = await new PriceAlertService(storage, cg, priceAlertOptions()).save('owner', { coin: 'btc' }, { thresholdPct: 5, code: 'COP' });
    expect(result).to.include({ code: 'COP', name: 'Bitcoin from CoinGecko', symbol: 'BTC' });
    const [url, opts] = get.firstCall.args;
    expect(new URL(url).searchParams.get('vs_currency')).to.equal('usd');
    expect(new URL(url).searchParams.get('ids')).to.equal('bitcoin');
    expect(opts.headers['x-cg-pro-api-key']).to.equal('test-pro-key');
    const [key, metadata] = cache.storeGlobalCache.firstCall.args;
    expect(key).to.equal('cgPriceAlertMetadata:bitcoin');
    expect(metadata).to.deep.equal({ name: 'Bitcoin from CoinGecko', symbol: 'BTC' });
    cache.checkAndUseGlobalCache.callsFake((requested, _duration, cb) => cb(null, requested === key ? metadata : undefined));
    expect(await cg.resolvePriceAlertAsset({ coin: 'BTC' })).to.deep.equal({
      assetKey: 'native:btc', coin: 'btc', providerId: 'bitcoin', ...metadata
    });
    expect(get.callCount).to.equal(1);
  });
  it('never caches missing or invalid native metadata', async () => {
    for (const body of [[], [{ id: 'ethereum', name: 'Ethereum', symbol: 'eth' }],
      [{ id: 'bitcoin', name: ' ', symbol: 'btc' }], [{ id: 'bitcoin', name: 'Bitcoin' }]]) {
      get.callsFake((_url, _opts, cb) => cb(null, { statusCode: 200, body }));
      const err = await cg.resolvePriceAlertAsset({ coin: 'btc' }).catch(error => error);
      expect(err.message).to.equal('CoinGecko asset metadata unavailable');
    }
    expect(cache.storeGlobalCache.called).to.equal(false);
  });
  it('requests full precision per-currency changes and seconds with Pro credentials, without cache', async () => {
    const fixture = { 'usd-coin': { cop: 4000, cop_24h_change: -6, last_updated_at: now / 1000 } };
    get.callsFake((_url, _opts, cb) => cb(null, { statusCode: 200, body: fixture }));
    expect(await cg.priceAlertPrices(['bitcoin', 'usd-coin'], ['USD', 'COP'])).to.equal(fixture);
    const [url, opts] = get.firstCall.args;
    const parsed = new URL(url);
    expect(parsed.pathname).to.equal('/api/v3/simple/price');
    expect(Object.fromEntries(parsed.searchParams.entries())).to.deep.equal({
      ids: 'bitcoin,usd-coin', vs_currencies: 'usd,cop', include_24hr_change: 'true', include_last_updated_at: 'true', precision: 'full'
    });
    expect(opts.headers).to.include({ 'User-Agent': 'bitcore-wallet-service', 'x-cg-pro-api-key': 'test-pro-key' });
    expect(opts.timeout).to.equal(15000);
    expect(cache.checkAndUseGlobalCache.called).to.equal(false);
    expect(readPriceObservation('usd-coin', 'COP', fixture['usd-coin'], now, 300000).observation.change24hPct).to.equal(-6);
  });
  it('identifies the service for public price requests without sending a Pro key', async () => {
    delete config.coinGecko.apiKey;
    get.callsFake((_url, _opts, cb) => cb(null, { statusCode: 200, body: {} }));
    await cg.priceAlertPrices(['bitcoin'], ['USD']);
    const { headers } = get.firstCall.args[1];
    expect(headers['User-Agent']).to.equal('bitcore-wallet-service');
    expect(headers).not.to.have.property('x-cg-pro-api-key');
  });
  it('rejects 429 and timeout once without a stale-cache fallback or retry', async () => {
    for (const failure of ['429', 'timeout']) {
      get.resetHistory();
      get.callsFake((_url, _opts, cb) => failure === '429' ? cb(null, { statusCode: 429, body: {} }) : cb({ code: 'ETIMEDOUT' }));
      let failed = false;
      try { await cg.priceAlertPrices(['bitcoin'], ['USD']); } catch { failed = true; }
      expect(failed).to.equal(true); expect(get.callCount).to.equal(1);
      expect(cache.checkAndUseGlobalCache.called).to.equal(false);
    }
  });
});

describe('Price alert observation validation', () => {
  const valid = { usd: 100, usd_24h_change: 0, last_updated_at: now / 1000 };
  it('accepts zero change and converts provider seconds to milliseconds', () => {
    expect(readPriceObservation('bitcoin', 'USD', valid, now, 300000).observation).to.include({ observedAt: now, change24hPct: 0 });
  });
  for (const [field, values] of Object.entries({ usd: [undefined, null, '100', NaN, Infinity, 0, -1],
    usd_24h_change: [undefined, null, '0', NaN, Infinity], last_updated_at: [undefined, null, '1800000000', NaN, Infinity, 0, now] })) {
    for (const value of values) {
      it(`rejects ${field}=${String(value)}`, () => {
        expect(readPriceObservation('bitcoin', 'USD', { ...valid, [field]: value }, now, 300000).observation).to.equal(undefined);
      });
    }
  }
  it('isolates missing currencies and stale or future observations', () => {
    expect(readPriceObservation('bitcoin', 'EUR', valid, now, 300000).reason).to.equal('invalid_price');
    expect(readPriceObservation('bitcoin', 'USD', valid, now + 300001, 300000).reason).to.equal('stale');
    expect(readPriceObservation('bitcoin', 'USD', valid, now - 30001, 300000).reason).to.equal('future');
    expect(readPriceObservation('bitcoin', 'USD', valid, now + 300000, 300000).observation).not.to.equal(undefined);
  });
});

describe('Price alert Braze delivery', () => {
  const brazeDeviceId = 'da85e543-cfc3-4abe-a118-06c389bcca37';
  const braze = validatePriceAlertBrazeSettings({ pushServerUrlBraze: 'https://braze.invalid/', authorizationKeyBraze: 'secret' });
  const tracking = priceAlertAnalyticsTarget({ bwsTrackEventApi: 'https://events.invalid', bwsTrackEventApiKey: 'track-key' });
  const rule = {
    _id: 'rule', alertSetId: 'owner', enabled: true, createdAt: now, updatedAt: now, nextEligibleAt: 0,
    assetKey: `token:eth:${address}`, ...token, providerId: 'token', name: 'A & B', symbol: 'A+B', code: 'COP', thresholdPct: 5
  };
  const observation = { id: 'observation', providerId: 'token', code: 'COP', price: 4000, change24hPct: -6.12345, observedAt: now };
  const trigger = { rule, observation, externalUserId: 'recipient', brazeDeviceId, reservationId: 'attempt-id' };
  const pairHash = (user: string, device: string) => createHash('sha256').update(user + ':' + device.toLowerCase()).digest('hex');
  const pairList = (body: string) => body.match(/[a-f0-9]{64}/g) || [];
  const targeted = (i: number) => ({
    ...trigger, externalUserId: 'Recipient-' + i, brazeDeviceId: 'DA85E543-CFC3-4ABE-A118-' + String(i).padStart(12, '0')
  });
  let log;
  beforeEach(() => { log = sinon.stub(logger, 'info'); });
  afterEach(() => sinon.restore());
  it('drains analytics in bounded batches after a slow or failed request', () => {
    const analytics = new PriceAlertAnalytics(tracking);
    const http = sinon.stub();
    analytics.request = http as unknown as typeof analytics.request;
    const warn = sinon.stub(logger, 'warn');
    for (let i = 0; i < 205; i++) {
      analytics.track({ rule, observation, externalUserId: 'user-' + i }, now);
    }
    analytics.flush();
    expect(http.callCount).to.equal(1);
    expect(http.firstCall.args[0]).to.include({ url: 'https://events.invalid/users/track', followRedirect: false, timeout: 5000 });
    expect(http.firstCall.args[0].headers).to.deep.equal({ Authorization: 'Bearer track-key', 'Content-Type': 'application/json' });
    http.firstCall.args[1](new Error('request timed out'));
    http.secondCall.args[1](null, { statusCode: 201 }, { message: 'success', errors: [{ message: 'user-77' }] });
    http.thirdCall.args[1](null, { statusCode: 201 }, { message: 'success', events_processed: 55 });
    expect(http.getCalls().map(call => call.args[0].body.events.length)).to.deep.equal([75, 75, 55]);
    expect(warn.callCount).to.equal(2);
    expect(JSON.stringify(warn.getCalls().map(call => call.args))).not.to.match(/user-77|track-key|push-key/);
    expect(http.lastCall.args[0].body.events[54]).to.deep.equal({
      name: 'BitPay App - Price Alert Triggered', external_id: 'user-204', time: new Date(now).toISOString(),
      _update_existing_only: true,
      properties: { coin: 'a+b', threshold_pct: 5, direction: 'down', pct_change: -6.12345, suppressed: false }
    });
  });
  it('reports rejected and partially processed batches without retrying or exposing either key', () => {
    const analytics = new PriceAlertAnalytics(tracking);
    const http = sinon.stub();
    analytics.request = http as unknown as typeof analytics.request;
    const warn = sinon.stub(logger, 'warn');
    for (const [statusCode, body] of [[403, { message: 'invalid track-key' }], [200, { message: 'error' }],
      [201, { message: 'success', events_processed: 0 }], [201, { message: 'success' }]]) {
      analytics.track({ rule, observation, externalUserId: 'private-user' }, now);
      analytics.flush();
      http.lastCall.args[1](null, { statusCode, body });
    }
    expect(warn.callCount).to.equal(3);
    expect(JSON.stringify(warn.getCalls().map(call => call.args))).not.to.match(/private-user|track-key|push-key/);
    expect(http.callCount).to.equal(4);
    expect(http.getCalls().every(call => call.args[0].headers.Authorization === 'Bearer track-key')).to.equal(true);
  });
  it('batches 121 distinct profiles and devices into 50, 50 and 21 exact destination pairs', async () => {
    const sender = new PriceAlertDelivery(priceAlertOptions(), braze);
    const http = sinon.stub().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
    sender.request = http as unknown as typeof sender.request;
    const recipients = Array.from({ length: 121 }, (_, i) => targeted(i));
    const accepted = sinon.spy();
    await sender.send(recipients, accepted);
    expect(http.getCalls().map(call => call.args[0].body.external_user_ids.length)).to.deep.equal([50, 50, 21]);
    expect(accepted.getCalls().flatMap(call => call.args[0])).to.deep.equal(recipients);
    for (const [i, call] of http.getCalls().entries()) {
      const batch = recipients.slice(i * 50, (i + 1) * 50);
      const { external_user_ids, messages } = call.args[0].body;
      expect(external_user_ids).to.deep.equal(batch.map(item => item.externalUserId));
      expect(pairList(messages.apple_push.alert.body)).to.deep.equal(batch.map(item => pairHash(item.externalUserId, item.brazeDeviceId)));
      expect(messages.android_push.alert).to.equal(messages.apple_push.alert.body);
      expect(JSON.stringify(messages)).not.to.match(/Recipient-|da85e543/i);
    }
  });

  it('keeps the user ID case-sensitive and excludes swapped profiles and devices', async () => {
    const a = { ...targeted(1), externalUserId: "Case:É,'{% abort_message('bad') %}" };
    const b = { ...targeted(2), externalUserId: a.externalUserId.toLowerCase() };
    const sender = new PriceAlertDelivery(priceAlertOptions(), braze);
    const http = sinon.stub().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
    sender.request = http as unknown as typeof sender.request;
    await sender.send([a, b]);
    expect(http.callCount).to.equal(1);
    const { messages } = http.firstCall.args[0].body;
    const hashes = pairList(messages.apple_push.alert.body);
    expect(hashes).to.deep.equal([pairHash(a.externalUserId, a.brazeDeviceId), pairHash(b.externalUserId, b.brazeDeviceId)]);
    expect(hashes).not.to.include(pairHash(a.externalUserId, b.brazeDeviceId));
    expect(hashes).not.to.include(pairHash(b.externalUserId, a.brazeDeviceId));
    expect(JSON.stringify(messages)).not.to.match(/case:|da85e543|abort_message\('bad'\)/i);
  });

  it('guards both platforms with the same Liquid and keeps the device out of metadata and links', () => {
    const message = priceAlertMessage(trigger, now + 10);
    const hash = pairHash(trigger.externalUserId, brazeDeviceId);
    const guard = '{% assign alert_user = {{${user_id}}} %}' +
      '{% assign alert_device = {{targeted_device.${id}}} | downcase %}' +
      "{% assign alert_pair = alert_user | append: ':' | append: alert_device | sha2 %}" +
      `{% assign alert_targets = '${hash}' | split: ',' %}` +
      "{% unless alert_targets contains alert_pair %}{% abort_message('Price alert destination mismatch') %}{% endunless %}";
    expect(message.apple_push.alert).to.deep.equal({ title: 'Price Alert: A & B', body: guard + 'A & B has moved 5%. View the latest price.' });
    expect(message.android_push.alert).to.equal(message.apple_push.alert.body);
    expect(message.android_push.extra).to.deep.equal(message.apple_push.extra);
    expect(JSON.stringify(message)).not.to.contain(brazeDeviceId);
    expect(JSON.stringify(message.apple_push.extra)).not.to.contain(hash);
    expect(message.apple_push.custom_uri).not.to.contain(hash);
    expect(message.apple_push.extra).to.include({ thresholdPct: 5, change24hPct: -6.12345, direction: 'down', code: 'COP',
      observedAt: now, sentAt: now + 10, observationId: 'observation', notification_type: 'price_alert' });
    const link = new URL(message.apple_push.custom_uri);
    expect(link.hostname).to.equal('exchange-rate');
    expect(link.searchParams.get('currencyAbbreviation')).to.equal('a+b');
    expect(link.searchParams.get('tokenAddress')).to.equal(address);
    expect(link.searchParams.get('chain')).to.equal('eth');
    expect(link.searchParams.get('thresholdPct')).to.equal('5');
    expect(link.searchParams.get('direction')).to.equal('down');
    expect(link.searchParams.get('sentAt')).to.equal(String(message.apple_push.extra.sentAt));
    expect(message.android_push.custom_uri).to.equal(message.apple_push.custom_uri);
    expect(message.apple_push.custom_uri).to.include('a%2Bb');
  });
  it('does not interpret provider names and symbols as Liquid', () => {
    const injected = { ...rule, name: "{% abort_message('bad') %}", symbol: '{{secret}}' };
    const message = priceAlertMessage({ ...trigger, rule: injected }, now);
    expect(JSON.stringify(message)).not.to.contain(injected.name);
    expect(JSON.stringify(message)).not.to.contain(injected.symbol);
    expect(pairList(message.android_push.alert)).to.deep.equal([pairHash(trigger.externalUserId, brazeDeviceId)]);
  });
  it('addresses one profile once for two matching devices and omits invalid destinations', async () => {
    const otherDevice = '3473d5ee-b69f-45c8-905c-b33397b3958e';
    const sender = new PriceAlertDelivery(priceAlertOptions(), braze);
    const http = sinon.stub().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
    sender.request = http as unknown as typeof sender.request;
    const accepted = sinon.spy();
    const invalid = [{ ...trigger, externalUserId: ' ' }, { ...trigger, brazeDeviceId: undefined },
      { ...trigger, brazeDeviceId: "' %}{% endif %}" }];
    await sender.send(invalid, accepted);
    expect(http.called).to.equal(false);
    const second = { ...trigger, brazeDeviceId: otherDevice };
    await sender.send([trigger, ...invalid, second], accepted);
    expect(http.callCount).to.equal(1);
    expect(accepted.callCount).to.equal(1);
    const { external_user_ids, messages } = http.firstCall.args[0].body;
    expect(external_user_ids).to.deep.equal([trigger.externalUserId]);
    const hashes = [brazeDeviceId, otherDevice].map(id => pairHash(trigger.externalUserId, id));
    expect(pairList(messages.apple_push.alert.body)).to.deep.equal(hashes);
    expect(messages.android_push.alert).to.equal(messages.apple_push.alert.body);
    expect(accepted.firstCall.args[0]).to.deep.equal([trigger, second]);
    const logs = JSON.stringify(log.getCalls().map(call => call.args));
    for (const value of [brazeDeviceId, otherDevice, ...hashes]) expect(logs).not.to.contain(value);
  });
  it('keeps different payloads separate even when the visible ticker is shared', async () => {
    const sender = new PriceAlertDelivery(priceAlertOptions(), braze);
    const http = sinon.stub().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
    sender.request = http as unknown as typeof sender.request;
    const variants = [trigger, { ...trigger, rule: { ...rule, thresholdPct: 10 } },
      { ...trigger, rule: { ...rule, code: 'USD' } }, { ...trigger, rule: { ...rule, chain: 'matic', assetKey: 'token:matic:' + address } },
      { ...trigger, observation: { ...observation, id: 'different' } }, { ...trigger, observation: { ...observation, change24hPct: 6 } }];
    await sender.send(variants);
    expect(http.callCount).to.equal(variants.length);
    for (const [i, item] of variants.entries()) {
      const messages = http.getCall(i).args[0].body.messages;
      expect(messages).to.deep.equal(priceAlertMessage(item, messages.apple_push.extra.sentAt));
    }
  });
  it('flushes sparse groups on one deadline and cancels the timer when the poll drains', async () => {
    const clock = sinon.useFakeTimers({ now, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const sender = new PriceAlertDelivery(priceAlertOptions({ brazeBatchWaitMs: 500 }), braze);
      const http = sinon.stub().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
      sender.request = http as unknown as typeof sender.request;
      const pool = sender.createPool();
      pool.enqueue([targeted(1)]);
      clock.tick(499);
      pool.enqueue([targeted(2)]);
      expect(http.called).to.equal(false);
      clock.tick(1);
      expect(http.callCount).to.equal(1);
      const body = http.firstCall.args[0].body;
      expect(body.external_user_ids).to.deep.equal(['Recipient-1', 'Recipient-2']);
      expect(body.messages.apple_push.extra.sentAt).to.equal(now + 500);
      expect(new URL(body.messages.apple_push.custom_uri).searchParams.get('sentAt')).to.equal(String(now + 500));
      pool.enqueue([targeted(3)]);
      await pool.drain();
      expect(http.callCount).to.equal(2);
      clock.tick(500);
      expect(http.callCount).to.equal(2);
    } finally { clock.restore(); }
  });
  it('groups identical guarded messages into <=50 recipients with bounded concurrency and reporting IDs', async () => {
    const settings = priceAlertOptions({
      brazeConcurrency: 2, maxOutstandingDeliveries: 121,
      campaignId: 'campaign', appleMessageVariationId: 'apple', androidMessageVariationId: 'android'
    });
    const sender = new PriceAlertDelivery(settings, braze);
    let inflight = 0; let max = 0;
    const http = sinon.stub().callsFake((opts, cb) => {
      inflight++; max = Math.max(max, inflight);
      expect(opts.url).to.equal('https://braze.invalid/messages/send');
      expect(opts.headers.Authorization).to.equal('Bearer secret');
      expect(opts.timeout).to.equal(10000); expect(opts.body).not.to.have.property('recipient_subscription_state');
      expect(opts.body.campaign_id).to.equal('campaign');
      expect(opts.body.messages.apple_push.message_variation_id).to.equal('apple');
      expect(opts.body.messages.android_push.message_variation_id).to.equal('android');
      setImmediate(() => { inflight--; cb(null, { statusCode: 201 }, { message: 'success', dispatch_id: 'dispatch' }); });
    });
    sender.request = http as unknown as typeof sender.request;
    await sender.send(Array.from({ length: 121 }, (_, i) => ({ ...trigger, externalUserId: 'recipient' + i })));
    expect(http.getCalls().map(call => call.args[0].body.external_user_ids.length)).to.deep.equal([50, 50, 21]);
    expect(max).to.equal(2);
    expect(log.firstCall.args[1]).to.include({ outcome: 'accepted', dispatchId: 'dispatch' });
  });
  it('flushes partial batches at capacity and counts all recipients until their request finishes', async () => {
    const opts = priceAlertOptions({ brazeConcurrency: 1, maxOutstandingDeliveries: 5, brazeBatchSize: 2 });
    const sender = new PriceAlertDelivery(opts, braze);
    const http = sinon.stub();
    sender.request = http as unknown as typeof sender.request;
    const accepted = sinon.spy();
    const pool = sender.createPool(accepted);
    pool.enqueue([targeted(1)]);
    expect(http.called).to.equal(false);
    pool.enqueue([targeted(2)]);
    expect(http.callCount).to.equal(1);
    pool.enqueue([{ ...targeted(3), rule: { ...rule, thresholdPct: 20 } }]);
    pool.enqueue([targeted(4), targeted(5)]);
    expect(http.callCount).to.equal(1);
    const available = pool.waitForCapacity();
    http.firstCall.args[1](new Error('timeout'));
    expect(await available).to.equal(2);
    expect(http.secondCall.args[0].body.external_user_ids).to.deep.equal(['Recipient-4', 'Recipient-5']);
    http.secondCall.args[1](null, { statusCode: 201 }, { message: 'success' });
    await new Promise(resolve => setImmediate(resolve));
    expect(await pool.waitForCapacity()).to.equal(4);
    expect(http.thirdCall.args[0].body.external_user_ids).to.deep.equal(['Recipient-3']);
    expect(http.thirdCall.args[0].body.messages.android_push.extra.thresholdPct).to.equal(20);
    http.thirdCall.args[1](null, { statusCode: 400 }, { message: 'rejected' });
    await pool.drain();
    expect(await pool.waitForCapacity()).to.equal(5);
    expect(accepted.callCount).to.equal(1);
    expect(accepted.firstCall.args[0]).to.deep.equal([targeted(4), targeted(5)]);
  });
  describe('queued batches', () => {
    const alert = (id: number, thresholdPct = 5) => ({ ...targeted(id), rule: { ...rule, thresholdPct } });
    const setup = (brazeBatchSize: number, maxOutstandingDeliveries = 10) => {
      const opts = priceAlertOptions({ brazeConcurrency: 1, brazeBatchWaitMs: 500, brazeBatchSize, maxOutstandingDeliveries });
      const sender = new PriceAlertDelivery(opts, braze);
      const http = sinon.stub();
      sender.request = http as unknown as typeof sender.request;
      const accepted = sinon.spy();
      const pool = sender.createPool(accepted);
      const finish = async (index: number) => {
        http.getCall(index).args[1](null, { statusCode: 201 }, { message: 'success' });
        await new Promise(resolve => setImmediate(resolve));
      };
      const recipients = () => http.getCalls().map(call => call.args[0].body.external_user_ids);
      return { pool, finish, recipients, accepted, http };
    };
    let clock: sinon.SinonFakeTimers;
    beforeEach(() => { clock = sinon.useFakeTimers({ now, toFake: ['Date', 'setTimeout', 'clearTimeout'] }); });
    afterEach(() => clock.restore());

    it('grows queued groups as staggered completions free one slot at a time', async () => {
      const { pool, finish, recipients, http } = setup(3, 4);
      pool.enqueue([alert(1), alert(2, 10), alert(3, 15), alert(4, 20)]);
      const available = pool.waitForCapacity();
      await finish(0);
      expect(await available).to.equal(1);
      pool.enqueue([alert(5, 15)]);
      await finish(1);
      expect(await pool.waitForCapacity()).to.equal(1);
      pool.enqueue([alert(6, 20)]);
      await finish(2);
      expect(recipients()).to.deep.equal([
        ['Recipient-1'], ['Recipient-2'], ['Recipient-3', 'Recipient-5'], ['Recipient-4', 'Recipient-6']
      ]);
      const body = http.thirdCall.args[0].body.messages.apple_push.alert.body;
      expect(pairList(body)).to.deep.equal([3, 5].map(i => pairHash(targeted(i).externalUserId, targeted(i).brazeDeviceId)));
      await finish(3);
      expect(await pool.waitForCapacity()).to.equal(4);
    });

    it('keeps a newer group fillable when the older full group with the same key starts sending', async () => {
      const { pool, finish, recipients } = setup(2);
      pool.enqueue([alert(1, 10), alert(2, 10)]);
      pool.enqueue([alert(3)]);
      clock.tick(500);
      pool.enqueue([alert(4), alert(5)]);
      clock.tick(500);
      await finish(0);
      pool.enqueue([alert(6)]);
      await finish(1);
      expect(recipients()).to.deep.equal([
        ['Recipient-1', 'Recipient-2'], ['Recipient-3', 'Recipient-4'], ['Recipient-5', 'Recipient-6']
      ]);
      await finish(2);
      expect(await pool.waitForCapacity()).to.equal(10);
    });

    it('never adds recipients to a request in flight or its acceptance callback', async () => {
      const { pool, finish, accepted, recipients } = setup(5);
      pool.enqueue([alert(1)]);
      clock.tick(500);
      pool.enqueue([alert(2)]);
      clock.tick(500);
      await finish(0);
      expect(accepted.firstCall.args[0]).to.deep.equal([alert(1)]);
      expect(await pool.waitForCapacity()).to.equal(9);
      expect(recipients()).to.deep.equal([['Recipient-1'], ['Recipient-2']]);
      await finish(1);
      expect(accepted.secondCall.args[0]).to.deep.equal([alert(2)]);
    });

    it('preserves queue order and the pending deadline when a queued group fills', async () => {
      const { pool, finish, recipients } = setup(2);
      pool.enqueue([alert(1), alert(2, 10), alert(3, 15)]);
      clock.tick(500);
      pool.enqueue([alert(4, 20)]);
      clock.tick(499);
      pool.enqueue([alert(5, 10)]);
      await finish(0);
      await finish(1);
      await finish(2);
      expect(recipients()).to.deep.equal([['Recipient-1'], ['Recipient-2', 'Recipient-5'], ['Recipient-3']]);
      clock.tick(1);
      expect(recipients()[3]).to.deep.equal(['Recipient-4']);
      await finish(3);
      expect(await pool.waitForCapacity()).to.equal(10);
    });

    it('keeps individual delivery when brazeBatchSize is one', async () => {
      const { pool, finish, recipients } = setup(1);
      pool.enqueue([alert(1), alert(2), alert(3)]);
      await finish(0);
      await finish(1);
      expect(recipients()).to.deep.equal([['Recipient-1'], ['Recipient-2'], ['Recipient-3']]);
      await finish(2);
    });

    it('makes progress below the batch size without a timer or drain', async () => {
      const { pool, finish, recipients } = setup(50, 2);
      pool.enqueue([alert(1), alert(2)]);
      expect(recipients()).to.deep.equal([['Recipient-1', 'Recipient-2']]);
      const available = pool.waitForCapacity();
      await finish(0);
      expect(await available).to.equal(2);
      pool.enqueue([alert(3), alert(4)]);
      expect(recipients()[1]).to.deep.equal(['Recipient-3', 'Recipient-4']);
      await finish(1);
      expect(await pool.waitForCapacity()).to.equal(2);
    });
  });

  it('logs accepted, rejected and unknown outcomes and never retries', async () => {
    for (const [err, response, body, outcome] of [[null, { statusCode: 200 }, { message: 'success' }, 'accepted'],
      [null, { statusCode: 400 }, { message: 'bad template: ' + brazeDeviceId, errors: ['invalid'] }, 'rejected'],
      [null, { statusCode: 413 }, {}, 'rejected'], [null, { statusCode: 415 }, {}, 'rejected'],
      [null, { statusCode: 408 }, {}, 'unknown'], [null, { statusCode: 503 }, {}, 'unknown'],
      [null, { statusCode: 400 }, { message: 'success' }, 'unknown'],
      [null, { statusCode: 400 }, { dispatch_id: 'possibly-sent' }, 'unknown'],
      [{ code: 'ECONNRESET' }, { statusCode: 400 }, {}, 'unknown'],
      [null, { statusCode: 200 }, { message: 'bad request' }, 'unknown'],
      [{ code: 'ETIMEDOUT' }, undefined, undefined, 'unknown'], [{ code: 'ECONNRESET' }, undefined, undefined, 'unknown']]) {
      const sender = new PriceAlertDelivery(priceAlertOptions(), braze);
      const http = sinon.stub().callsFake((_opts, cb) => cb(err, response, body)); sender.request = http as unknown as typeof sender.request;
      await sender.send([trigger]);
      expect(http.callCount).to.equal(1); expect(log.lastCall.args[1].outcome).to.equal(outcome);
      expect(JSON.stringify(http.firstCall.args[0].body)).not.to.contain(trigger.reservationId);
      expect(JSON.stringify(log.lastCall.args)).not.to.contain(brazeDeviceId);
    }
  });
  it('logs a successful batch with nonfatal errors as accepted and preserves the dispatch ID', async () => {
    const sender = new PriceAlertDelivery(priceAlertOptions(), braze);
    const http = sinon.stub().callsFake((_opts, cb) => cb(null, { statusCode: 201 }, {
      message: 'success', dispatch_id: 'partial-dispatch', errors: ['recipient issue', 'another diagnostic']
    }));
    sender.request = http as unknown as typeof sender.request;
    await sender.send(['a', 'b', 'c'].map(externalUserId => ({ ...trigger, externalUserId })));
    expect(http.callCount).to.equal(1);
    expect(log.callCount).to.equal(1);
    expect(log.firstCall.args[1]).to.include({ outcome: 'accepted', status: 201, recipients: 3, errorCount: 2, dispatchId: 'partial-dispatch' });
  });
  it('POSTs to the exact endpoint built at startup, including when the base ends in a newline', async () => {
    const received: string[] = [];
    const receiver = createServer((req, res) => {
      received.push(req.url);
      req.resume();
      const ok = req.method === 'POST' && req.headers.authorization === 'Bearer fixture' &&
        ['/messages/send', '/relay/v1/messages/send'].includes(req.url);
      res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: ok ? 'success' : 'bad route' }));
    });
    await new Promise<void>((resolve, reject) => receiver.once('error', reject).listen(0, '127.0.0.1', resolve));
    try {
      const origin = 'http://127.0.0.1:' + (receiver.address() as AddressInfo).port;
      for (const suffix of ['', '/', '/\n', '/relay/v1///\r\n']) {
        const settings = { pushServerUrlBraze: origin + suffix, authorizationKeyBraze: 'fixture' };
        const target = validatePriceAlertBrazeSettings(settings);
        const sender = new PriceAlertDelivery(priceAlertOptions(), target);
        settings.pushServerUrlBraze = origin + '/changed';
        await sender.send([{ ...trigger, externalUserId: 'local-fixture' }]);
        expect(log.lastCall.args[1].outcome).to.equal('accepted');
      }
      expect(received).to.deep.equal(['/messages/send', '/messages/send', '/messages/send', '/relay/v1/messages/send']);
    } finally {
      await new Promise<void>(resolve => receiver.close(() => resolve()));
    }
  });
  it('leaves the wallet sender request and callback semantics unchanged', () => {
    const sender = new PushNotificationsService();
    sender.pushServerUrlBraze = 'https://braze.invalid'; sender.authorizationKeyBraze = 'key';
    const http = sinon.stub().callsFake((_opts, cb) => cb(null, { statusCode: 500 }));
    sender.request = http as unknown as typeof sender.request;
    const callback = sinon.spy(); sender._makeBrazeRequest({ messages: {} }, callback);
    const opts = http.firstCall.args[0];
    expect(opts).not.to.have.property('timeout');
    expect(opts).not.to.have.property('followRedirect');
    expect(callback.firstCall.args).to.deep.equal([null, { statusCode: 500 }]);
  });
});
