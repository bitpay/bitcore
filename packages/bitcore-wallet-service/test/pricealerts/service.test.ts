import { createHash, randomUUID } from 'crypto';
import { setDefaultResultOrder } from 'dns';
import { expect } from 'chai';
import express from 'express';
import { MongoClient } from 'mongodb';
import * as secp256k1 from 'secp256k1';
import sinon from 'sinon';
import supertest from 'supertest';
import config from '../../src/config';
import { CoinGeckoService, canonicalCoinGeckoAsset } from '../../src/externalservices/coingecko';
import { Constants } from '../../src/lib/common/constants';
import { Defaults } from '../../src/lib/common/defaults';
import { Utils } from '../../src/lib/common/utils';
import { ExpressApp } from '../../src/lib/expressapp';
import logger from '../../src/lib/logger';
import { PriceAlertAnalytics } from '../../src/lib/pricealerts/analytics';
import { PriceAlertDelivery, PriceAlertDeliveryPool } from '../../src/lib/pricealerts/delivery';
import { priceAlertAnalyticsTarget, priceAlertOptions, validatePriceAlertBrazeSettings } from '../../src/lib/pricealerts/config';
import type { PriceAlertOptions } from '../../src/lib/pricealerts/config';
import { PriceAlertService } from '../../src/lib/pricealerts/service';
import { PRICE_ALERT_COLLECTIONS, PRICE_ALERT_COOLDOWN_MS, PriceAlertStorage } from '../../src/lib/pricealerts/storage';
import { PriceAlertWorker, readPriceObservation } from '../../src/lib/pricealerts/worker';
import { authAppRequest, verifyAppIdentity } from '../../src/lib/routes/middleware/authAppRequest';
import { authRequest } from '../../src/lib/routes/middleware/authRequest';
import { registerPriceAlertRoutes } from '../../src/lib/routes/pricealerts';
import { WalletService } from '../../src/lib/server';
import { Storage } from '../../src/lib/storage';
import { PushNotificationsService } from '../../src/lib/pushnotificationsservice';
import fixture from '../fixtures/price-alert-signatures.json';
import testConfig from '../test-config';

setDefaultResultOrder('ipv4first');
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest();
const pairHash = (user: string, deviceId: string) => hash(user + ':' + deviceId.toLowerCase()).toString('hex');
const key = hash('bws-price-alerts-test-vector-1 (throwaway)');
const secondKey = hash('independent app identity');
const publicKey = (privateKey = key) => Buffer.from(secp256k1.publicKeyCreate(privateKey)).toString('hex');
const sign = (message: string, privateKey = key) => Buffer.from(secp256k1.signatureExport(secp256k1.ecdsaSign(hash(message), privateKey).signature)).toString('hex');
const owner = (privateKey = key) => hash(Buffer.from(publicKey(privateKey), 'hex')).toString('hex');
const options = () => priceAlertOptions({ enabled: true, workerEnabled: true });
const braze = validatePriceAlertBrazeSettings({ pushServerUrlBraze: 'https://braze.invalid/relay/', authorizationKeyBraze: 'push-key' });
const tracking = priceAlertAnalyticsTarget({
  bwsTrackEventApi: 'https://events.invalid/analytics/', bwsTrackEventApiKey: 'events-key'
});
const asset = { assetKey: 'native:btc', coin: 'btc', providerId: 'bitcoin', name: 'Bitcoin', symbol: 'BTC' };
const device = 'da85e543-cfc3-4abe-a118-06c389bcca37';
const otherDevice = '3473d5ee-b69f-45c8-905c-b33397b3958e';
const registerBody = { externalUserId: 'braze-profile', brazeDeviceId: device, priceAlertsEnabled: true, pushEnabled: true };
// Keep the MongoDB TTL index from collecting test reservations as historical.
const now = Math.floor(Date.now() / 1000) * 1000;
const market = (change = 10.2) => ({ bitcoin: { usd: 100, usd_24h_change: change, last_updated_at: Date.now() / 1000 } });
const originalTimers = { setTimeout: global.setTimeout, clearTimeout: global.clearTimeout };

describe('Price alert app signing', () => {
  for (const vector of fixture.vectors) {
    for (const form of ['signatureLowS', 'signatureHighS']) {
      it(`verifies BitAuth ${form}: ${vector.message}`, () => {
        expect(verifyAppIdentity(vector.message, fixture.publicKeyCompressed, vector[form])).to.equal(owner());
        expect(verifyAppIdentity(vector.message, fixture.publicKeyUncompressed, vector[form])).to.equal(owner());
        expect(Utils.verifyMessage(vector.message, vector[form], fixture.publicKeyCompressed)).to.equal(false);
        const imported = secp256k1.signatureImport(Buffer.from(vector[form], 'hex'));
        expect(secp256k1.ecdsaVerify(imported, hash(vector.message), Buffer.from(fixture.publicKeyCompressed, 'hex')))
          .to.equal(form === 'signatureLowS');
        expect(secp256k1.ecdsaVerify(secp256k1.signatureNormalize(imported), hash(hash(vector.message)),
          Buffer.from(fixture.publicKeyCompressed, 'hex'))).to.equal(false);
      });
    }
  }
  it('rejects both authoritative DELETE signatures with a tampered coin', () => {
    for (const signature of [fixture.vectors[1].signatureLowS, fixture.vectors[1].signatureHighS]) {
      let error;
      try { verifyAppIdentity('delete|/v1/pricealerts/?coin=eth|{}', fixture.publicKeyCompressed, signature); }
      catch (err) { error = err; }
      expect(error?.code).to.equal('NOT_AUTHORIZED');
    }
  });
});

describe('Price alert API, persistence and worker (Mongo)', function() {
  this.timeout(15000);
  let client: MongoClient;
  let storage: Storage;
  let db: PriceAlertStorage;
  let provider: CoinGeckoService;
  let service: PriceAlertService;
  let clock;
  let previousOptions;
  let resolve;
  let prices;
  let sent;
  let delivery;

  before(async () => {
    expect(testConfig.mongoDb.dbname).to.equal('bws_test');
    client = await MongoClient.connect(testConfig.mongoDb.uri, { useUnifiedTopology: true, serverSelectionTimeoutMS: 5000 });
    storage = new Storage({ db: client.db('bws_test') });
    db = storage.priceAlerts;
    // These tests use the real secondary indexes, and wait for their builds.
    await PriceAlertStorage.createIndexes(storage.db);
  });
  beforeEach(async () => {
    for (const collection of Object.values(PRICE_ALERT_COLLECTIONS)) await storage.db.collection(collection).deleteMany({});
    previousOptions = config.priceAlertsOpts;
    config.priceAlertsOpts = options();
    clock = sinon.useFakeTimers({ now, toFake: ['Date'] });
    sinon.stub(logger, 'info');
    sinon.stub(logger, 'error');
    sinon.stub(WalletService, 'getStorage').returns(storage);
    resolve = sinon.stub(CoinGeckoService.prototype, 'resolvePriceAlertAsset').callsFake(async query => {
      const selector = canonicalCoinGeckoAsset(query);
      return { ...selector, providerId: selector.coin === 'eth' ? 'ethereum' : 'bitcoin', name: selector.coin === 'eth' ? 'Ethereum' : 'Bitcoin', symbol: (selector.coin || 'TOKEN').toUpperCase() };
    });
    provider = new CoinGeckoService(storage);
    prices = sinon.stub(provider, 'priceAlertPrices').callsFake(async () => market());
    service = new PriceAlertService(db, provider, options());
    sent = [];
    delivery = {
      send: sinon.stub().callsFake(async items => { sent.push(...items); }),
      // The storage tests observe the exact reservation order, one recipient at a time.
      createPool: () => new PriceAlertDeliveryPool(priceAlertOptions({ brazeBatchSize: 1 }), delivery.send)
    };
  });
  afterEach(() => {
    config.priceAlertsOpts = previousOptions;
    // Restore timer spies before the clock; otherwise a spy can reinstall the
    // fake setTimeout after the clock has already restored the real timer.
    sinon.restore();
    clock.restore();
    expect(global.setTimeout).to.equal(originalTimers.setTimeout);
    expect(global.clearTimeout).to.equal(originalTimers.clearTimeout);
  });
  after(async () => { if (client) await client.close(); });

  const api = (ignoreRateLimiter = true) => {
    const app = express();
    app.use(express.json());
    const router = express.Router();
    registerPriceAlertRoutes(router, { ignoreRateLimiter });
    app.use('/bws/api', router);
    return app;
  };
  const call = (app, method, path, body?, privateKey = key, signedPath = path) => {
    let req = supertest(app)[method]('/bws/api' + path)
      .set('x-identity', publicKey(privateKey))
      .set('x-signature', sign(`${method}|${signedPath}|${JSON.stringify(body ?? {})}`, privateKey));
    if (body !== undefined) req = req.set('Content-Type', 'application/json').send(body);
    return req;
  };
  const register = (id = owner(), fields = {}) => db.saveRegistration(id, { ...registerBody, externalUserId: 'profile-' + id, ...fields });
  const rule = async (id = owner(), code = 'USD', threshold = 5, chosenAsset = asset) => {
    await db.saveRule(id, chosenAsset, threshold, code);
    return db.getRule(id, chosenAsset.assetKey);
  };
  const worker = () => new PriceAlertWorker(db, provider, delivery, options());
  const observation = (change = 10.2, code = 'USD') => ({ id: 'test-observation', providerId: 'bitcoin', code, price: 100, change24hPct: change, observedAt: Date.now() });

  it('lists an unregistered identity without writing records', async () => {
    const response = await call(api(), 'get', '/v1/pricealerts/').expect(200);
    expect(response.body).to.deep.equal({ registration: { registered: false }, alerts: [] });
    expect(await db.getRegistration(owner())).to.equal(null);
  });

  it('serves and delivers an alert without a priceAlertsOpts override', async () => {
    delete config.priceAlertsOpts;
    const app = api();
    await call(app, 'put', '/v1/pricealerts/registration/', registerBody).expect(200);
    await call(app, 'put', '/v1/pricealerts/?coin=btc', { thresholdPct: 10, code: 'USD' }).expect(200);

    const defaultWorker = new PriceAlertWorker(db, provider, delivery, priceAlertOptions(config.priceAlertsOpts));
    await defaultWorker.poll();
    expect(sent.map(alert => alert.externalUserId)).to.deep.equal([registerBody.externalUserId]);
  });

  describe('explicit API settings', () => {
    beforeEach(() => {
      sinon.stub(WalletService, 'initialize').callsArg(1);
    });

    const start = (priceAlertsOpts: Partial<PriceAlertOptions>) => {
      const instance = new ExpressApp();
      instance.start({ priceAlertsOpts, ignoreRateLimiter: true }, () => {});
      return instance.app;
    };

    it('can disable one API instance without changing the imported configuration', async () => {
      const app = start({ enabled: false });
      const response = await call(app, 'get', '/v1/pricealerts/').expect(400);
      expect(response.body.code).to.equal('PRICE_ALERTS_DISABLED');
      expect(config.priceAlertsOpts.enabled).to.equal(true);
      await call(api(), 'get', '/v1/pricealerts/').expect(200);
    });

    it('replaces imported thresholds and ignores worker-only overrides', async () => {
      const app = start({ thresholds: [7], brazeTimeoutMs: 0 });
      await register();
      const path = '/v1/pricealerts/?coin=btc';
      await call(app, 'put', path, { thresholdPct: 10, code: 'USD' }).expect(400);
      await call(app, 'put', path, { thresholdPct: 7, code: 'USD' }).expect(200);
    });

    it('overrides the rule limit while inheriting unspecified thresholds', async () => {
      config.priceAlertsOpts = { thresholds: [7], maxEnabledRules: 2 };
      const app = start({ maxEnabledRules: 1 });
      await register();
      const body = { thresholdPct: 7, code: 'USD' };
      await call(app, 'put', '/v1/pricealerts/?coin=btc', body).expect(200);
      const response = await call(app, 'put', '/v1/pricealerts/?coin=eth', body).expect(400);
      expect(response.body.code).to.equal('PRICE_ALERTS_LIMIT');
    });
  });

  describe('configurable thresholds', () => {
    for (const change of [0.1, -0.1]) {
      it(`accepts 0.1% by default and sends at ${change}% with the normal cooldown`, async () => {
        delete config.priceAlertsOpts;
        const app = api();
        await call(app, 'put', '/v1/pricealerts/registration/', registerBody).expect(200);
        const saved = await call(app, 'put', '/v1/pricealerts/?coin=btc', { thresholdPct: 0.1, code: 'USD' }).expect(200);
        expect(saved.body.thresholdPct).to.equal(0.1);
        const list = await call(app, 'get', '/v1/pricealerts/').expect(200);
        expect(list.body.alerts[0].thresholdPct).to.equal(0.1);
        await register('standard'); await rule('standard');
        const sender = new PriceAlertDelivery(options(), braze);
        const push = sinon.stub().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
        sender.request = push as unknown as typeof sender.request;
        const analytics = new PriceAlertAnalytics();
        const track = sinon.spy(analytics, 'track');
        const w = new PriceAlertWorker(db, provider, sender, options(), analytics);
        prices.resolves(market(0.0999));
        await w.poll();
        expect(push.called).to.equal(false);
        prices.resolves(market(change));
        await w.poll();
        await w.poll();
        expect(push.callCount).to.equal(1);
        const { messages, external_user_ids } = push.firstCall.args[0].body;
        expect(external_user_ids).to.deep.equal([registerBody.externalUserId]);
        expect(messages.android_push.alert).to.include('0.1%');
        expect(messages.apple_push.extra.thresholdPct).to.equal(0.1);
        expect(new URL(messages.apple_push.custom_uri).searchParams.get('thresholdPct')).to.equal('0.1');
        expect(track.firstCall.args[0].rule.thresholdPct).to.equal(0.1);
        expect((await db.getRule(owner(), asset.assetKey)).nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
      });
    }

    it('uses an unsorted custom list for signed saves and worker evaluation', async () => {
      config.priceAlertsOpts = { thresholds: [12, 0.05] };
      const app = api();
      await register();
      for (const thresholdPct of [0.1, 5, 10, '0.05']) {
        await call(app, 'put', '/v1/pricealerts/?coin=btc', { thresholdPct, code: 'USD' }).expect(400);
      }
      await call(app, 'put', '/v1/pricealerts/?coin=btc', { thresholdPct: 0.05, code: 'USD' }).expect(200);
      prices.resolves(market(-0.05));
      await new PriceAlertWorker(db, provider, delivery, priceAlertOptions(config.priceAlertsOpts)).poll();
      expect(sent.map(item => item.rule.thresholdPct)).to.deep.equal([0.05]);
    });

    it('ignores retired thresholds even when the same market qualifies for a supported alert', async () => {
      await register(); await rule(owner(), 'USD', 0.1);
      config.priceAlertsOpts = { thresholds: [5, 10, 15, 20] };
      const w = new PriceAlertWorker(db, provider, delivery, priceAlertOptions(config.priceAlertsOpts));
      expect(await w.poll()).to.equal('idle');
      expect(prices.called).to.equal(false);
      await register('standard'); await rule('standard');
      prices.resolves(market(6));
      await w.poll();
      expect(sent.map(item => item.rule.alertSetId)).to.deep.equal(['standard']);
      expect((await db.getRule(owner(), asset.assetKey)).nextEligibleAt).to.equal(0);
      const app = api();
      await call(app, 'put', '/v1/pricealerts/?coin=btc', { thresholdPct: 0.1, code: 'USD' }).expect(400);
      await call(app, 'put', '/v1/pricealerts/?coin=btc', { thresholdPct: 5, code: 'USD' }).expect(200);
      await w.poll();
      expect(sent.map(item => item.rule.alertSetId)).to.deep.equal(['standard', owner()]);
    });

    it('avoids scanning a market below its lowest enabled threshold', async () => {
      await register(); await rule();
      const candidates = sinon.spy(db, 'candidates');
      prices.resolves(market(0.5));
      await worker().poll();
      expect(candidates.called).to.equal(false);
    });
  });

  describe('HTTP error responses', () => {
    const routes = [
      { method: 'get', path: '/v1/pricealerts/', operation: 'listRules', body: undefined, failure: { code: 11600 } },
      { method: 'put', path: '/v1/pricealerts/registration/', operation: 'saveRegistration', body: registerBody, failure: { code: 403 } },
      { method: 'put', path: '/v1/pricealerts/?coin=btc', operation: 'saveRule', body: { thresholdPct: 5, code: 'USD' }, failure: {} },
      { method: 'delete', path: '/v1/pricealerts/?coin=btc', operation: 'disableRule', body: undefined, failure: { statusCode: 503 } }
    ] as const;
    for (const route of routes) {
      it(`returns a generic 500 for a failed ${route.operation} and serves the next request`, async () => {
        await register();
        const app = api();
        const failure = Object.assign(new Error('private database diagnostic'), route.failure);
        const operation = sinon.stub(PriceAlertStorage.prototype, route.operation).rejects(failure);
        await call(app, route.method, route.path, route.body)
          .expect(500, { error: 'Error: Internal server error' });
        expect((logger.error as sinon.SinonStub).getCalls().some(call => call.args.includes(failure))).to.equal(true);
        operation.restore();
        await call(app, route.method, route.path, route.body).expect(200);
      });
    }

    it('preserves selector, client and genuine provider statuses and messages', async () => {
      await register();
      const app = api();
      const body = { thresholdPct: 10, code: 'USD' };
      await call(app, 'delete', '/v1/pricealerts/?chain=eth&tokenAddress=bad')
        .expect(400, { error: 'Invalid tokenAddress' });
      await call(app, 'put', '/v1/pricealerts/?coin=btc', { ...body, thresholdPct: 1 })
        .expect(400, { code: 'BADREQUEST', message: 'Invalid thresholdPct' });
      for (const statusCode of [429, 503]) {
        const detail = { message: 'CoinGecko unavailable', statusCode, code: 12345 };
        resolve.rejects(statusCode === 429 ? Object.assign(new Error(), detail) : detail);
        await call(app, 'put', '/v1/pricealerts/?coin=btc', body).expect(statusCode, { error: 'CoinGecko unavailable' });
      }
      resolve.rejects(Object.assign(new Error('internal provider diagnostic'), { statusCode: 12000 }));
      await call(app, 'put', '/v1/pricealerts/?coin=btc', body).expect(500, { error: 'Error: Internal server error' });
    });

    it('serves the API independently of worker campaign and timer settings', async () => {
      config.priceAlertsOpts = { ...options(), campaignId: 'campaign', brazeTimeoutMs: 2_147_483_648 };
      await call(api(), 'get', '/v1/pricealerts/').expect(200);
    });
  });
  it('authenticates the exact mount-relative path, encoding, order and trailing slash', async () => {
    const app = api();
    const path = '/v1/pricealerts/?x=a%20b&y=%2f';
    await call(app, 'get', path).expect(200);
    await call(app, 'get', path, undefined, key, '/bws/api' + path).expect(401);
    await call(app, 'get', path, undefined, key, '/v1/pricealerts/?y=%2f&x=a%20b').expect(401);
    await call(app, 'get', path, undefined, key, '/v1/pricealerts/?x=a+b&y=%2F').expect(401);
    await call(app, 'get', '/v1/pricealerts', undefined, key, '/v1/pricealerts/').expect(401);
    await call(app, 'get', '/v1/pricealerts').expect(200);
  });
  it('rejects missing, malformed and invalid credentials and array mutation bodies', async () => {
    const app = api();
    await supertest(app).get('/bws/api/v1/pricealerts/').expect(401);
    for (const identity of ['', 'copayer-id', '02' + 'ff'.repeat(32), '00']) {
      await supertest(app).get('/bws/api/v1/pricealerts/').set('x-identity', identity).set('x-signature', '00').expect(401);
    }
    for (const signature of ['zz', '123', '30'.repeat(80), '00']) {
      await supertest(app).get('/bws/api/v1/pricealerts/').set('x-identity', publicKey()).set('x-signature', signature).expect(401);
    }
    await call(app, 'put', '/v1/pricealerts/registration/', []).expect(400);
    await call(app, 'put', '/v1/pricealerts/registration/', registerBody, secondKey)
      .set('x-identity', publicKey()).expect(401);
  });
  it('rejects query tampering before any rule is changed', async () => {
    await register();
    await rule();
    await rule(owner(), 'USD', 5, { ...asset, assetKey: 'native:eth', coin: 'eth' });
    const app = api();
    await call(app, 'delete', '/v1/pricealerts/?coin=eth', undefined, key, '/v1/pricealerts/?coin=btc').expect(401);
    expect((await db.listRules(owner())).length).to.equal(2);
    await supertest(app).delete('/bws/api/v1/pricealerts/?coin=btc').set('x-identity', fixture.publicKeyCompressed)
      .set('x-signature', fixture.vectors[1].signatureHighS).expect(200);
    expect((await db.listRules(owner())).map(r => r.coin)).to.deep.equal(['eth']);
  });
  it('keeps wallet authentication on its copayer and double-SHA convention', async () => {
    const lookup = sinon.stub(storage, 'fetchCopayerLookup').resolves(null);
    const app = express();
    app.use(express.json());
    app.get('/v1/pricealerts/', authRequest(), (_req, res) => res.sendStatus(200));
    await supertest(app).get('/v1/pricealerts/').set('x-identity', publicKey())
      .set('x-signature', fixture.vectors[0].signatureLowS).expect(401);
    expect(lookup.firstCall.args[0]).to.equal(publicKey());
  });
  it('isolates owners sharing a destination and rejects ownership overrides', async () => {
    const app = api();
    for (const privateKey of [key, secondKey]) await call(app, 'put', '/v1/pricealerts/registration/', registerBody, privateKey).expect(200);
    await call(app, 'put', '/v1/pricealerts/?coin=btc', { thresholdPct: 10, code: 'USD' }).expect(200);
    const other = await call(app, 'get', '/v1/pricealerts/', undefined, secondKey).expect(200);
    expect(other.body.alerts).to.deep.equal([]);
    await call(app, 'delete', '/v1/pricealerts/?coin=btc', undefined, secondKey).expect(200);
    expect((await db.listRules(owner())).length).to.equal(1);
    await call(app, 'put', '/v1/pricealerts/?coin=btc', { thresholdPct: 10, code: 'USD', ownerId: owner() }, secondKey).expect(400);
  });
  it('validates initial registration and preserves supplied-field update semantics', async () => {
    const app = api();
    for (const body of [{}, { externalUserId: 'x' }, { ...registerBody, pushEnabled: 1 }, { ...registerBody, externalUserId: 'x'.repeat(257) }]) {
      await call(app, 'put', '/v1/pricealerts/registration/', body).expect(400);
    }
    await call(app, 'put', '/v1/pricealerts/registration/', { ...registerBody, priceAlertsEnabled: false }).expect(200);
    await call(app, 'put', '/v1/pricealerts/registration/', { externalUserId: 'new-profile' }).expect(200);
    let registration = await db.getRegistration(owner());
    expect(registration.priceAlertsEnabled).to.equal(false);
    await call(app, 'put', '/v1/pricealerts/registration/', { pushEnabled: false }).expect(200);
    registration = await db.getRegistration(owner());
    expect(registration.externalUserId).to.equal('new-profile');
    expect(registration.brazeDeviceId).to.equal(device);
    expect(registration.pushEnabled).to.equal(false);
  });
  it('validates signed device updates and returns the canonical device on registration and list', async () => {
    const app = api();
    const path = '/v1/pricealerts/registration/';
    for (const brazeDeviceId of ['', 1, {}, [device], 'undefined', '00000000-0000-0000-0000-000000000000',
      device + '\n', device + "' %}{% abort_message() %}"]) {
      await call(app, 'put', path, { ...registerBody, brazeDeviceId }).expect(400);
    }
    const initial = await call(app, 'put', path, { ...registerBody, brazeDeviceId: device.toUpperCase() }).expect(200);
    expect(initial.body).to.deep.equal({ registered: true, ...registerBody });
    await call(app, 'put', path, { brazeDeviceId: otherDevice }).expect(200);
    const list = await call(app, 'get', '/v1/pricealerts/').expect(200);
    expect(list.body.registration).to.deep.equal({ ...initial.body, brazeDeviceId: otherDevice });
    const cleared = await call(app, 'put', path, { brazeDeviceId: null }).expect(200);
    expect(cleared.body).to.deep.equal({ ...initial.body, brazeDeviceId: null });
  });
  it('requires registration, validates every threshold and fiat, and lists while paused', async () => {
    const app = api();
    await call(app, 'put', '/v1/pricealerts/?coin=btc', { thresholdPct: 5, code: 'USD' }).expect(400);
    await register(owner(), { priceAlertsEnabled: false, pushEnabled: false });
    for (const thresholdPct of [5, 10, 15, 20]) {
      await call(app, 'put', '/v1/pricealerts/?coin=btc', { thresholdPct, code: 'COP' }).expect(200);
    }
    for (const body of [{ thresholdPct: 6, code: 'USD' }, { thresholdPct: '5', code: 'USD' }, { thresholdPct: 5, code: 'FAKE' }]) {
      await call(app, 'put', '/v1/pricealerts/?coin=btc', body).expect(400);
    }
    const response = await call(app, 'get', '/v1/pricealerts/').expect(200);
    expect(response.body.alerts[0]).to.include({ thresholdPct: 20, code: 'COP', name: 'Bitcoin' });
    expect(response.body.alerts[0]).not.to.have.property('nextEligibleAt');
    expect(response.body.registration.priceAlertsEnabled).to.equal(false);
  });
  it('preserves updatedAt on identical retries and cooldown across every configuration change', async () => {
    await register();
    await service.save(owner(), { coin: 'btc' }, { thresholdPct: 10, code: 'USD' });
    const first = await db.getRule(owner(), asset.assetKey);
    expect(first.nextEligibleAt).to.equal(0);
    await db.reserve(first, observation(), Date.now(), randomUUID());
    clock.tick(1000);
    await service.save(owner(), { coin: 'btc' }, { thresholdPct: 10, code: 'USD' });
    expect((await db.getRule(owner(), asset.assetKey)).updatedAt).to.equal(first.updatedAt);
    await service.disable(owner(), { coin: 'btc' });
    const disabled = await db.getRule(owner(), asset.assetKey);
    expect(disabled.nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
    clock.tick(1000);
    await service.disable(owner(), { coin: 'btc' });
    expect((await db.getRule(owner(), asset.assetKey)).updatedAt).to.equal(disabled.updatedAt);
    await service.save(owner(), { coin: 'btc' }, { thresholdPct: 5, code: 'EUR' });
    await service.register(owner(), { priceAlertsEnabled: false });
    await service.register(owner(), { externalUserId: 'new-destination' });
    await service.register(owner(), { priceAlertsEnabled: true });
    const final = await db.getRule(owner(), asset.assetKey);
    expect(final.nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
    expect(final.code).to.equal('EUR');
    expect(await db.reserve(final, observation(10, 'EUR'), Date.now(), randomUUID())).to.equal(false);
  });
  for (const chosen of [asset, {
    assetKey: 'token:eth:0x' + 'ab'.repeat(20), chain: 'eth', tokenAddress: '0x' + 'ab'.repeat(20),
    providerId: 'stored-token', name: 'Stored Token', symbol: 'TOKEN'
  }]) {
    it(`edits, retries and re-enables ${chosen.assetKey} without an available resolver`, async () => {
      await register();
      const first = await rule(owner(), 'USD', 5, chosen as any);
      await db.reserve(first, observation(), now, randomUUID());
      resolve.resetHistory(); resolve.rejects(new Error('resolver unavailable'));
      const query = 'tokenAddress' in chosen
        ? { chain: chosen.chain, tokenAddress: chosen.tokenAddress, coin: 'locally-valid-symbol' }
        : { coin: chosen.coin };
      clock.tick(1000);
      await service.save(owner(), query, { thresholdPct: 10, code: 'EUR' });
      const edited = await db.getRule(owner(), chosen.assetKey);
      expect(edited.nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
      expect(edited.updatedAt).to.equal(now + 1000);
      expect(edited).to.include({ thresholdPct: 10, code: 'EUR', providerId: chosen.providerId, name: chosen.name, symbol: chosen.symbol });
      clock.tick(1000);
      await service.save(owner(), query, { thresholdPct: 10, code: 'EUR' });
      expect(await db.getRule(owner(), chosen.assetKey)).to.deep.equal(edited);
      await service.disable(owner(), query);
      await service.save(owner(), query, { thresholdPct: 15, code: 'COP' });
      const enabled = await db.getRule(owner(), chosen.assetKey);
      expect(enabled).to.include({ enabled: true, thresholdPct: 15, code: 'COP', nextEligibleAt: now + PRICE_ALERT_COOLDOWN_MS });
      if ('tokenAddress' in chosen) expect(enabled).not.to.have.property('coin');
      expect(resolve.called).to.equal(false);
    });
  }
  it('still requires successful provider resolution for a new rule', async () => {
    await register();
    resolve.rejects(new Error('resolver unavailable'));
    try {
      await service.save(owner(), { coin: 'btc' }, { thresholdPct: 10, code: 'USD' });
      throw new Error('Expected provider failure');
    } catch (err) {
      expect(err.message).to.equal('resolver unavailable');
    }
    expect(resolve.callCount).to.equal(1);
    expect(await db.getRule(owner(), asset.assetKey)).to.equal(null);
  });
  it('disables locally with aliases, equivalent EVM case and ignored token coin', async () => {
    await register();
    const token = { assetKey: 'token:matic:0x' + 'ab'.repeat(20), chain: 'matic', tokenAddress: '0x' + 'ab'.repeat(20), providerId: 'token', name: 'Token', symbol: 'T' };
    await rule(owner(), 'USD', 5, token as any);
    resolve.resetHistory();
    await call(api(), 'delete', '/v1/pricealerts/?chain=pol&tokenAddress=0x' + 'AB'.repeat(20) + '&coin=WRONG').expect(200);
    expect(resolve.called).to.equal(false);
    expect((await db.getRule(owner(), token.assetKey)).enabled).to.equal(false);
  });
  for (const prefix of ['', '0x']) {
    it(`uses a single EVM rule when initially saved ${prefix ? 'with' : 'without'} 0x`, async () => {
      const app = api();
      const address = 'ab'.repeat(20);
      const first = prefix + address.toUpperCase();
      const second = (prefix ? '' : '0x') + address;
      const path = '/v1/pricealerts/?chain=eth&tokenAddress=';
      const assetKey = 'token:eth:0x' + address;
      await register();
      await call(app, 'put', path + first, { thresholdPct: 5, code: 'USD' }).expect(200);
      const original = await db.getRule(owner(), assetKey);
      const edit = await call(app, 'put', path + second, { thresholdPct: 20, code: 'USD' }).expect(200);
      expect(edit.body).to.include({ tokenAddress: '0x' + address, assetKey, thresholdPct: 20 });
      const rules = await db.listRules(owner());
      expect(rules).to.have.length(1);
      expect(rules[0]).to.include({ _id: original._id, assetKey, thresholdPct: 20 });
      prices.callsFake(async () => market(6));
      await worker().poll();
      expect(sent).to.be.empty;
      prices.callsFake(async () => market(20));
      await worker().poll();
      expect(sent).to.have.length(1);
      await call(app, 'delete', path + second).expect(200, { disabled: true });
      expect(await db.listRules(owner())).to.be.empty;
      await call(app, 'put', path + first, { thresholdPct: 5, code: 'USD' }).expect(200);
      expect(await db.getRule(owner(), assetKey)).to.include({ _id: original._id, nextEligibleAt: now + PRICE_ALERT_COOLDOWN_MS });
      await worker().poll();
      expect(sent).to.have.length(1);
      expect(resolve.callCount).to.equal(1);
    });
  }
  describe('Arc USDC alerts', () => {
    const address = Constants.ARC.USDC_CONTRACT_ADDRESS;
    const path = '/v1/pricealerts/?chain=arc&tokenAddress=';
    const body = { thresholdPct: 5, code: 'USD' };
    const usdc = { providerId: 'usd-coin', name: 'USD Coin', symbol: 'USDC' };

    it('accepts only the native selector and sends a single notification', async () => {
      const app = api();
      await register();
      resolve.callsFake(async query => ({ ...canonicalCoinGeckoAsset(query), ...usdc }));
      await call(app, 'put', '/v1/pricealerts/?coin=arc', body).expect(200);
      for (const token of [address, address.slice(2)]) {
        await call(app, 'put', path + token, body)
          .expect(400, { code: 'BADREQUEST', message: 'Use coin=arc for native USDC on Arc' });
      }
      expect(resolve.callCount).to.equal(1);
      expect((await db.listRules(owner())).map(item => item.assetKey)).to.deep.equal(['native:arc']);
      prices.resolves({ 'usd-coin': market().bitcoin });
      await worker().poll();
      expect(sent.map(item => item.rule.assetKey)).to.deep.equal(['native:arc']);
    });

    it('still allows disabling a previously stored Arc USDC contract rule', async () => {
      const token = canonicalCoinGeckoAsset({ chain: 'arc', tokenAddress: address });
      await register();
      await db.saveRule(owner(), { ...token, ...usdc }, 5, 'USD');
      await call(api(), 'delete', path + address).expect(200, { disabled: true });
      expect((await db.getRule(owner(), token.assetKey)).enabled).to.equal(false);
      expect(resolve.called).to.equal(false);
    });

    it('allows other Arc tokens and the same address on another chain', async () => {
      const app = api();
      await register();
      await call(app, 'put', path + '0x' + 'ab'.repeat(20), body).expect(200);
      await call(app, 'put', '/v1/pricealerts/?chain=eth&tokenAddress=' + address, body).expect(200);
      expect(await db.countEnabledRules(owner())).to.equal(2);
    });
  });

  it('keeps Solana mint addresses that differ only in case independent', async () => {
    await register();
    const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    const other = mint.slice(0, -1) + 'V';
    for (const tokenAddress of [mint, other]) {
      await service.save(owner(), { chain: 'sol', tokenAddress }, { thresholdPct: 5, code: 'USD' });
    }
    expect(await db.countEnabledRules(owner())).to.equal(2);
    await service.disable(owner(), { chain: 'sol', tokenAddress: mint });
    const { alerts } = await service.list(owner());
    expect(alerts.map(alert => alert.tokenAddress)).to.deep.equal([other]);
  });
  it('caps newly enabled rules but permits editing and idempotent saving', async () => {
    await register();
    service = new PriceAlertService(db, provider, priceAlertOptions({ maxEnabledRules: 1 }));
    await service.save(owner(), { coin: 'btc' }, { thresholdPct: 5, code: 'USD' });
    await service.save(owner(), { coin: 'btc' }, { thresholdPct: 10, code: 'USD' });
    try { await service.save(owner(), { coin: 'eth' }, { thresholdPct: 5, code: 'USD' }); throw new Error('Expected limit'); }
    catch (err) { expect(err.code).to.equal('PRICE_ALERTS_LIMIT'); }
    await service.disable(owner(), { coin: 'btc' });
    await service.save(owner(), { coin: 'eth' }, { thresholdPct: 5, code: 'USD' });
    try { await service.save(owner(), { coin: 'btc' }, { thresholdPct: 5, code: 'USD' }); throw new Error('Expected limit'); }
    catch (err) { expect(err.code).to.equal('PRICE_ALERTS_LIMIT'); }
  });

  it('admits exactly one concurrent save for the 20th slot across API instances', async () => {
    delete config.priceAlertsOpts;
    await register();
    for (let i = 0; i < 19; i++) {
      await rule(owner(), 'USD', 5, { ...asset, assetKey: 'asset-' + i });
    }
    // Both API instances see room before either provider lookup finishes.
    let release: () => void;
    const ready = new Promise<void>(done => { release = done; });
    resolve.callsFake(async query => {
      if (resolve.callCount === 2) release();
      await ready;
      return { ...asset, ...canonicalCoinGeckoAsset(query) };
    });
    const body = { thresholdPct: 10, code: 'USD' };
    const responses = await Promise.all(['btc', 'eth'].map(coin =>
      call(api(), 'put', '/v1/pricealerts/?coin=' + coin, body)));
    expect(responses.map(r => r.status).sort()).to.deep.equal([200, 400]);
    expect(responses.find(r => r.status === 400).body.code).to.equal('PRICE_ALERTS_LIMIT');
    expect(await db.countEnabledRules(owner())).to.equal(20);
    const winner = responses.find(r => r.status === 200).body.coin;
    await call(api(), 'put', '/v1/pricealerts/?coin=' + winner, { ...body, thresholdPct: 15 }).expect(200);
    await call(api(), 'put', '/v1/pricealerts/?coin=ltc', body).expect(400);
    expect(resolve.callCount).to.equal(2);
  });

  it('serializes re-enables at a configured limit and lets identical retries edit the winner', async () => {
    await register();
    const services = [db, storage.priceAlerts].map(store => new PriceAlertService(store, provider, priceAlertOptions({ maxEnabledRules: 1 })));
    const body = { thresholdPct: 5, code: 'USD' };
    const coins = ['btc', 'eth'];
    for (const coin of coins) {
      await service.save(owner(), { coin }, body);
      await service.disable(owner(), { coin });
    }
    resolve.resetHistory();
    const saves = await Promise.allSettled(coins.map((coin, i) => services[i].save(owner(), { coin }, body)));
    expect(saves.filter(r => r.status === 'fulfilled')).to.have.length(1);
    expect(saves.find(r => r.status === 'rejected')).to.have.nested.property('reason.code', 'PRICE_ALERTS_LIMIT');
    const enabled = await db.listRules(owner());
    expect(enabled).to.have.length(1);
    const coin = enabled[0].coin;
    await services[0].disable(owner(), { coin });
    await Promise.all(services.map(s => s.save(owner(), { coin }, body)));
    expect(await db.countEnabledRules(owner())).to.equal(1);
    expect(resolve.called).to.equal(false);
  });

  it('allows existing rules to be edited or disabled after lowering the limit', async () => {
    await register();
    const body = { thresholdPct: 5, code: 'USD' };
    for (const coin of ['btc', 'eth']) await service.save(owner(), { coin }, body);
    const limited = new PriceAlertService(db, provider, priceAlertOptions({ maxEnabledRules: 1 }));
    await limited.save(owner(), { coin: 'btc' }, { ...body, thresholdPct: 10 });
    expect(await db.countEnabledRules(owner())).to.equal(2);
    await limited.disable(owner(), { coin: 'btc' });
    const failure = await limited.save(owner(), { coin: 'btc' }, body).catch(err => err);
    expect(failure.code).to.equal('PRICE_ALERTS_LIMIT');
    await limited.disable(owner(), { coin: 'eth' });
    await limited.save(owner(), { coin: 'btc' }, body);
    expect(await db.countEnabledRules(owner())).to.equal(1);
  });

  it('enforces uniqueness under concurrent upserts before secondary indexes exist', async () => {
    await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_RULES).dropIndexes();
    await Promise.all(Array.from({ length: 12 }, () => register()));
    await Promise.all(Array.from({ length: 12 }, () => rule()));
    expect(await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_REGISTRATIONS).countDocuments({})).to.equal(1);
    expect(await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_RULES).countDocuments({})).to.equal(1);
    await PriceAlertStorage.createIndexes(storage.db);
  });
  it('returns the same disabled error on all routes without accessing storage', async () => {
    config.priceAlertsOpts = { enabled: false };
    const app = api();
    const getStorage = WalletService.getStorage as sinon.SinonStub;
    getStorage.resetHistory();
    for (const [method, path, body] of [['put', '/v1/pricealerts/registration/', registerBody], ['get', '/v1/pricealerts/', undefined],
      ['put', '/v1/pricealerts/?coin=btc', {}], ['delete', '/v1/pricealerts/?coin=btc', undefined]]) {
      const response = await call(app, method, path, body).expect(400);
      expect(response.body.code).to.equal('PRICE_ALERTS_DISABLED');
    }
    expect(getStorage.called).to.equal(false);
  });
  it('shares the 300 mutation budget for a trusted Cloudflare client across forwarded chains without delays', async () => {
    expect(Defaults.RateLimit.priceAlerts).to.include({ max: 300, windowMs: 600000, delayMs: 0 });
    const app = api(false);
    app.enable('trust proxy');
    await register();
    const viaIngress = (request, chain: number, cfIp = '198.51.100.7') => request
      .set('CF-Connecting-IP', cfIp).set('X-Forwarded-For', `203.0.113.${1 + chain % 2}, ${cfIp}`);
    const mutations = [
      () => call(app, 'put', '/v1/pricealerts/registration/', {}),
      () => call(app, 'put', '/v1/pricealerts/?coin=btc', { thresholdPct: 5, code: 'USD' }),
      () => call(app, 'delete', '/v1/pricealerts/?coin=btc')
    ];
    for (let i = 0; i < 300; i++) await viaIngress(mutations[i % 3](), i).expect(200);
    await viaIngress(mutations[2](), 0).expect(429);
    await viaIngress(mutations[0](), 1).expect(429);
    await viaIngress(call(app, 'get', '/v1/pricealerts/'), 0).expect(200);
    await viaIngress(mutations[2](), 0, '198.51.100.8').expect(200).expect('X-RateLimit-Remaining', '299');
  });

  it('uses the Express IP for an untrusted peer, even with a Cloudflare header', async () => {
    for (const proxyTrust of [false, '192.0.2.0/24']) {
      const app = api(false);
      app.set('trust proxy', proxyTrust);
      const disable = (xff, cfIp) => call(app, 'delete', '/v1/pricealerts/?coin=btc')
        .set('X-Forwarded-For', xff).set('CF-Connecting-IP', cfIp);
      await disable('192.0.2.1', '198.51.100.7').expect(200).expect('X-RateLimit-Remaining', '299');
      await disable('192.0.2.1', '198.51.100.8').expect(200).expect('X-RateLimit-Remaining', '298');
      await disable('192.0.2.2', '198.51.100.7').expect(200).expect('X-RateLimit-Remaining', '297');
    }
  });

  it('falls back to the Express IP when a trusted peer supplies no single valid Cloudflare IP', async () => {
    const app = api(false);
    app.set('trust proxy', 'loopback');
    const disable = () => call(app, 'delete', '/v1/pricealerts/?coin=btc').set('X-Forwarded-For', '192.0.2.1');
    await disable().expect(200).expect('X-RateLimit-Remaining', '299');
    await disable().set('CF-Connecting-IP', 'not-an-ip').expect(200).expect('X-RateLimit-Remaining', '298');
    await disable().set('CF-Connecting-IP', '198.51.100.7, 198.51.100.8').expect(200).expect('X-RateLimit-Remaining', '297');
    await disable().set('CF-Connecting-IP', '2001:db8::7').expect(200).expect('X-RateLimit-Remaining', '299');
  });

  for (const change of [5, -5, -6, 10.2]) {
    it(`reserves on the first observation at ${change}%`, async () => {
      await register(); await rule(); prices.callsFake(async () => market(change));
      await worker().poll();
      expect(sent.length).to.equal(1);
      expect(sent[0].observation.change24hPct).to.equal(change);
    });
  }
  it('uses full precision and the selected fiat including COP', async () => {
    await register(); await rule(owner(), 'USD');
    await register('eur'); await rule('eur', 'EUR');
    await register('cop'); await rule('cop', 'COP');
    prices.resolves({ bitcoin: { usd: 100, usd_24h_change: 4.9, eur: 90, eur_24h_change: 5.1, cop: 400000, cop_24h_change: 5, last_updated_at: now / 1000 } });
    await worker().poll();
    expect(sent.map(item => item.rule.code).sort()).to.deep.equal(['COP', 'EUR']);
    prices.callsFake(async () => market(4.999)); await worker().poll();
    expect(sent.length).to.equal(2);
  });
  it('requires a numeric deadline and initializes missing deadlines without resetting cooldowns', async () => {
    const legacy = await rule('legacy');
    await rule('disabled');
    await db.disableRule('disabled', asset.assetKey);
    await db.reserve(await rule('cooling'), observation(), now, randomUUID());
    const rules = storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_RULES);
    await rules.updateMany({ alertSetId: { $in: ['legacy', 'disabled'] } }, { $unset: { nextEligibleAt: '' } });
    expect(await db.markets()).to.deep.equal([]);
    expect(await db.candidates(observation(), now, undefined, undefined, 10)).to.deep.equal([]);
    expect(await db.markSuppressed(legacy, now)).to.equal(false);
    expect(await db.reserve(legacy, observation(), now, randomUUID())).to.equal(false);

    // The one-time upgrade includes disabled rules, which can be re-enabled later.
    await rules.updateMany({ nextEligibleAt: { $exists: false } }, { $set: { nextEligibleAt: 0 } });
    expect((await db.getRule('disabled', asset.assetKey)).nextEligibleAt).to.equal(0);
    expect((await db.getRule('cooling', asset.assetKey)).nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
    expect(await db.markets()).to.deep.equal([{ providerId: 'bitcoin', code: 'USD', minThresholdPct: 5 }]);
    expect(await db.candidates(observation(), now, undefined, undefined, 10)).to.deep.equal([legacy]);
  });

  it('skips discovery of markets on cooldown until the exact eligibility boundary', async () => {
    await register(); await rule();
    const w = worker();
    const candidates = sinon.spy(db, 'candidates');
    await w.poll();
    const reads = candidates.callCount;
    clock.tick(PRICE_ALERT_COOLDOWN_MS - 1);
    expect(await w.poll()).to.equal('idle');
    expect(prices.callCount).to.equal(1);
    expect(candidates.callCount).to.equal(reads);
    clock.tick(1);
    expect(await w.poll()).to.equal('complete');
    expect(prices.callCount).to.equal(2);
    expect(sent).to.have.length(2);
  });
  it('computes the market minimum from eligible rules only', async () => {
    await register('low'); await register('high');
    const low = await rule('low', 'USD', 5);
    await rule('high', 'USD', 20);
    await db.reserve(low, observation(), now, randomUUID());
    expect(await db.markets()).to.deep.equal([{ providerId: 'bitcoin', code: 'USD', minThresholdPct: 20 }]);
    const candidates = sinon.spy(db, 'candidates');
    await worker().poll();
    expect(prices.calledOnce).to.equal(true);
    expect(candidates.called).to.equal(false);
  });
  it('enforces a shared direction cooldown and fires again on a sustained condition', async () => {
    await register(); await rule(owner(), 'USD', 10);
    const w = worker();
    for (const change of [9.8, 10.2, 10.8, -10.5]) { prices.callsFake(async () => market(change)); await w.poll(); }
    expect(sent.length).to.equal(1);
    clock.tick(PRICE_ALERT_COOLDOWN_MS);
    await w.poll();
    expect(sent.length).to.equal(2);
  });
  it('competing workers and repeated passes over one observation send once', async () => {
    await register(); await rule();
    await Promise.all([worker().poll(), worker().poll(), worker().poll()]);
    await worker().poll();
    expect(sent.length).to.equal(1);
    expect((await db.getRule(owner(), asset.assetKey)).nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
  });
  it('does not overlap polls within one worker', async () => {
    await register(); await rule();
    let release;
    prices.callsFake(() => new Promise(resolvePrice => { release = resolvePrice; }));
    const w = worker();
    const first = w.poll();
    while (!release) await new Promise(resolveWait => setImmediate(resolveWait));
    await w.poll();
    expect(prices.callCount).to.equal(1);
    release(market()); await first;
  });
  it('shares one provider request across subscribers and preserves separate canonical assets', async () => {
    for (let i = 0; i < 12; i++) { await register('sub' + i); await rule('sub' + i); }
    await register('arc'); await rule('arc', 'USD', 5, { ...asset, assetKey: 'native:arc', coin: 'arc' });
    await worker().poll();
    expect(prices.callCount).to.equal(1);
    expect(prices.firstCall.args).to.deep.equal([['bitcoin'], ['USD']]);
    expect(sent.length).to.equal(13);
  });
  it('skips paused, push-ineligible and missing registrations without cooldowns', async () => {
    await register('paused', { priceAlertsEnabled: false }); await rule('paused');
    await register('ineligible', { pushEnabled: false }); await rule('ineligible'); await rule('missing');
    await worker().poll(); expect(sent.length).to.equal(0);
    for (const id of ['paused', 'ineligible', 'missing']) expect((await db.getRule(id, asset.assetKey)).nextEligibleAt).to.equal(0);
    await register('paused'); await worker().poll(); expect(sent.length).to.equal(1);
  });
  it('honors an edit observed before the conditional reservation', async () => {
    await register(); await rule();
    const original = db.registrationsForRules.bind(db);
    sinon.stub(db, 'registrationsForRules').callsFake(async rules => {
      await db.saveRule(owner(), asset, 20, 'EUR');
      return original(rules);
    });
    await worker().poll(); expect(sent.length).to.equal(0);
    expect((await db.getRule(owner(), asset.assetKey)).nextEligibleAt).to.equal(0);
  });
  it('stops all further reservations in a poll after a database error', async () => {
    for (let i = 0; i < 4; i++) { await register('owner' + i); await rule('owner' + i); }
    const original = db.reserve.bind(db);
    const reserve = sinon.stub(db, 'reserve');
    reserve.onCall(0).callsFake(original); reserve.onCall(1).rejects(new Error('write concern timeout'));
    await worker().poll();
    expect(reserve.callCount).to.equal(2);
    expect(sent.length).to.equal(1);
  });
  it('fails closed on an unacknowledged or uncertain Mongo reservation result', async () => {
    const stored = await rule();
    for (const result of [{ result: { ok: 1 } }, { result: { ok: 0 }, matchedCount: 1, modifiedCount: 1 },
      { result: { ok: 1, writeConcernError: {} }, matchedCount: 1, modifiedCount: 1 }, { result: { ok: 1 }, matchedCount: 1, modifiedCount: 0 }]) {
      const collection = { updateOne: sinon.stub().resolves(result) };
      const uncertain = new Storage({ db: { collection: () => collection } as any }).priceAlerts;
      let failed = false;
      try { await uncertain.reserve(stored, observation(), now, randomUUID()); } catch { failed = true; }
      expect(failed).to.equal(true);
      expect(collection.updateOne.firstCall.args.length).to.equal(2); // no w override
    }
  });
  it('requires an acknowledged destination release before clearing the rule cooldown', async () => {
    const item = { rule: await rule(), observation: observation(), externalUserId: 'profile', brazeDeviceId: device, reservationId: randomUUID() };
    const rules = { updateMany: sinon.stub() };
    const deliveries = { updateMany: sinon.stub().resolves({ result: { ok: 1 } }) };
    const store = new Storage({ db: {
      collection: name => name === PRICE_ALERT_COLLECTIONS.PRICE_ALERT_DELIVERIES ? deliveries : rules
    } as any }).priceAlerts;
    expect(await store.releaseReservations([{ ...item, reservationId: '' }]).catch(err => err)).to.be.instanceOf(Error);
    expect(deliveries.updateMany.called).to.equal(false);
    expect(await store.releaseReservations([item]).catch(err => err)).to.be.instanceOf(Error);
    expect(deliveries.updateMany.calledOnce).to.equal(true);
    expect(rules.updateMany.called).to.equal(false);
    deliveries.updateMany.resolves({ result: { ok: 1 }, matchedCount: 1, modifiedCount: 1 });
    rules.updateMany.resolves({ result: { ok: 1, writeConcernError: {} }, matchedCount: 1, modifiedCount: 1 });
    expect(await store.releaseReservations([item]).catch(err => err)).to.be.instanceOf(Error);
    expect(rules.updateMany.calledOnce).to.equal(true);
  });
  it('rejects an unacknowledged suppression write instead of treating it as already recorded', async () => {
    const collection = { updateOne: sinon.stub().resolves({ result: { ok: 1 } }) };
    const uncertain = new Storage({ db: { collection: () => collection } as any }).priceAlerts;
    const result = await uncertain.markSuppressed(await rule(), now).catch(err => err);
    expect(result).to.be.instanceOf(Error);
  });
  it('continues past paused prefixes and reaches rules beyond a reservation bound in one poll', async () => {
    for (let i = 0; i < 9; i++) { await register('owner' + i); await rule('owner' + i); }
    const sorted = await db.candidates(observation(), now, undefined, undefined, 20);
    for (const item of sorted.slice(0, 6)) await db.saveRegistration(item.alertSetId, { priceAlertsEnabled: false });
    const w = worker(); w.pageSize = 2; w.maxReservationsPerMarket = 1;
    await w.poll();
    expect(sent.map(item => item.rule._id)).to.deep.equal(sorted.slice(6).map(item => item._id));
    expect(prices.callCount).to.equal(1);
  });
  it('retains the unprocessed next candidate when data goes stale between pages', async () => {
    for (let i = 0; i < 5; i++) { await register('owner' + i); await rule('owner' + i); }
    const sorted = await db.candidates(observation(), now, undefined, undefined, 20);
    for (const item of sorted.slice(0, 4)) await db.saveRegistration(item.alertSetId, { priceAlertsEnabled: false });
    const original = db.registrationsForRules.bind(db);
    let pages = 0;
    sinon.stub(db, 'registrationsForRules').callsFake(async rules => {
      if (++pages === 3) clock.tick(300001);
      return original(rules);
    });
    const w = worker(); w.pageSize = 2; w.maxReservationsPerMarket = 1;
    await w.poll(); expect(sent.length).to.equal(0);
    expect((await db.getRule(sorted[4].alertSetId, asset.assetKey)).nextEligibleAt).to.equal(0);
    await w.poll(); expect(sent.length).to.equal(1);
    expect(sent[0].rule._id).to.equal(sorted[4]._id);
  });
  it('a network timeout consumes cooldown without retry', async () => {
    await register(); await rule();
    const realDelivery = new PriceAlertDelivery(options(), braze);
    const http = sinon.stub().callsFake((_opts, cb) => cb(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    realDelivery.request = http as unknown as typeof realDelivery.request;
    const w = new PriceAlertWorker(db, provider, realDelivery, options());
    await w.poll(); await w.poll();
    expect(http.callCount).to.equal(1);
    expect((await db.getRule(owner(), asset.assetKey)).nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
  });
  it('skips timeout and 429 batches, continues healthy batches with two in flight', async () => {
    for (let i = 0; i < 4; i++) {
      await register('owner' + i); await rule('owner' + i, 'USD', 5, { ...asset, assetKey: 'asset' + i, providerId: 'market' + i });
    }
    let inflight = 0; let maximum = 0;
    prices.callsFake(async ids => {
      inflight++; maximum = Math.max(inflight, maximum);
      await new Promise(resolveWait => setImmediate(resolveWait)); inflight--;
      if (ids[0] === 'market0') throw { statusCode: 429 };
      if (ids[0] === 'market1') throw { code: 'ETIMEDOUT' };
      return { [ids[0]]: market().bitcoin };
    });
    await new PriceAlertWorker(db, provider, delivery, priceAlertOptions({ ...options(), coinGeckoBatchSize: 1 })).poll();
    expect(maximum).to.equal(2); expect(prices.callCount).to.equal(4); expect(sent.length).to.equal(2);
  });
  it('does no work with either switch off and keeps a disabled daemon idle', async () => {
    const markets = sinon.spy(db, 'markets');
    for (const opts of [{ enabled: false, workerEnabled: true }, { enabled: true, workerEnabled: false }]) {
      const w = new PriceAlertWorker(db, provider, delivery, priceAlertOptions(opts));
      w.start(); await w.poll(); w.stop();
    }
    expect(markets.called).to.equal(false); expect(prices.called).to.equal(false); expect(sent.length).to.equal(0);
  });

  it('keeps rules eligible until the app supplies a valid profile and device', async () => {
    const preferences = { externalUserId: 'braze-profile', priceAlertsEnabled: true, pushEnabled: true };
    await service.register(owner(), preferences);
    await service.save(owner(), { coin: 'btc' }, { thresholdPct: 5, code: 'USD' });
    await worker().poll();
    await db.saveRegistration(owner(), { brazeDeviceId: 'invalid' });
    await worker().poll();
    await service.register(owner(), { brazeDeviceId: null });
    await worker().poll();
    await db.saveRegistration(owner(), { externalUserId: '   ', brazeDeviceId: device });
    await worker().poll();
    expect(sent).to.be.empty;
    expect((await db.getRule(owner(), asset.assetKey)).nextEligibleAt).to.equal(0);
    expect(await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_DELIVERIES).countDocuments({})).to.equal(0);
    await service.register(owner(), { ...preferences, brazeDeviceId: device });
    await worker().poll();
    expect(sent.map(item => item.brazeDeviceId)).to.deep.equal([device]);
  });

  it('allows independent alerts and preferences on two devices sharing one Braze profile', async () => {
    await register('first', registerBody); await rule('first');
    await register('second', { ...registerBody, brazeDeviceId: otherDevice, pushEnabled: false });
    await rule('second', 'USD', 10);
    await worker().poll();
    expect(sent.map(item => item.brazeDeviceId)).to.deep.equal([device]);
    await service.register('second', { pushEnabled: true });
    await Promise.all([worker().poll(), worker().poll()]);
    expect(sent.map(item => [item.brazeDeviceId, item.rule.thresholdPct])).to.deep.equal([[device, 5], [otherDevice, 10]]);
    await service.register('first', { brazeDeviceId: otherDevice });
    expect((await db.getRule('first', asset.assetKey)).nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
  });

  it('targets only the device whose threshold is reached, even when the profile is already on cooldown elsewhere', async () => {
    const sender = new PriceAlertDelivery(options(), braze);
    const push = sinon.stub().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
    sender.request = push as unknown as typeof sender.request;
    const w = new PriceAlertWorker(db, provider, sender, options());
    await register('first', registerBody); await rule('first', 'USD', 5);
    await register('second', { ...registerBody, brazeDeviceId: otherDevice }); await rule('second', 'USD', 20);
    prices.callsFake(async () => market(6));
    await w.poll();
    expect(push.callCount).to.equal(1);
    clock.tick(60_000);
    prices.callsFake(async () => market(-21));
    await w.poll();
    expect(push.callCount).to.equal(2);
    for (const [i, target] of [device, otherDevice].entries()) {
      const { external_user_ids, messages } = push.getCall(i).args[0].body;
      expect(external_user_ids).to.deep.equal([registerBody.externalUserId]);
      expect(messages.apple_push.alert.body).to.contain(pairHash(registerBody.externalUserId, target));
      expect(messages.apple_push.alert.body).not.to.contain(pairHash(registerBody.externalUserId, i ? device : otherDevice));
      expect(messages.android_push.alert).to.equal(messages.apple_push.alert.body);
      expect(messages.android_push.extra.thresholdPct).to.equal(i ? 20 : 5);
    }
  });

  it('preserves independent ownership while sending just once to a shared Braze device', async () => {
    await register(owner(), registerBody); await register(owner(secondKey), registerBody);
    await rule(); await rule(owner(secondKey));
    await Promise.all([worker().poll(), worker().poll()]);
    expect(sent.map(item => item.externalUserId)).to.deep.equal(['braze-profile']);
    expect((await db.getRule(owner(), asset.assetKey)).nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
    await service.register(owner(), { externalUserId: 'new-profile', priceAlertsEnabled: false });
    expect((await db.getRegistration(owner(secondKey))).externalUserId).to.equal('braze-profile');
    expect((await db.getRule(owner(secondKey), asset.assetKey)).nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
  });

  it('atomically claims a destination across workers and reuses expired rows before TTL cleanup', async () => {
    const claim = () => storage.priceAlerts.reserveDestination('profile', device, asset.assetKey, Date.now(), randomUUID());
    const race = async () => (await Promise.all(Array.from({ length: 8 }, claim))).filter(Boolean);
    expect(await race()).to.have.length(1);
    expect(await db.reserveDestination('other', device, asset.assetKey, now, randomUUID())).to.equal(true);
    expect(await db.reserveDestination('profile', device, 'native:eth', now, randomUUID())).to.equal(true);
    expect(await db.reserveDestination('profile', otherDevice, asset.assetKey, now, randomUUID())).to.equal(true);
    clock.tick(PRICE_ALERT_COOLDOWN_MS - 1);
    expect(await claim()).to.equal(false);
    clock.tick(1);
    expect(await race()).to.have.length(1);
    const collection = storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_DELIVERIES);
    expect(await collection.countDocuments({})).to.equal(4);
    expect((await collection.indexes()).some(i => i.key.expiresAt === 1 && i.expireAfterSeconds === 0)).to.equal(true);
  });

  it('fails closed on uncertain destination writes and still sends earlier winners', async () => {
    for (const id of ['a', 'b', 'c']) { await register(id); await rule(id); }
    const reserve = sinon.stub(db, 'reserveDestination');
    reserve.onFirstCall().resolves(true);
    reserve.onSecondCall().rejects(new Error('ambiguous result'));
    expect(await worker().poll()).to.equal('error');
    expect(reserve.callCount).to.equal(2);
    expect(sent).to.have.length(1);
    const collection = { updateOne: sinon.stub().resolves({ result: { ok: 1 } }) };
    const uncertain = new Storage({ db: { collection: () => collection } as any }).priceAlerts;
    const failure = await uncertain.reserveDestination('a', device, 'native:btc', now, randomUUID()).catch(err => err);
    expect(failure).to.be.instanceOf(Error);
  });

  it('suppresses a new identity across polls, currencies and directions until the destination expires', async () => {
    await register('a', registerBody); await rule('a');
    await worker().poll();
    clock.tick(60_000);
    await register('b', registerBody); await rule('b', 'EUR', 15);
    prices.callsFake(async () => ({ bitcoin: { eur: 90, eur_24h_change: -16, last_updated_at: Date.now() / 1000 } }));
    await worker().poll();
    expect(sent).to.have.length(1);
    clock.tick(PRICE_ALERT_COOLDOWN_MS - 60_000);
    await register('c', registerBody); await rule('c', 'EUR', 10);
    await worker().poll();
    expect(sent.map(item => item.rule.alertSetId)).to.deep.equal(['a', 'c']);
  });

  it('uses the destination read in the current pass and honors a pause already present at that read', async () => {
    await register(); await rule();
    const original = db.registrationsForRules.bind(db);
    const read = sinon.stub(db, 'registrationsForRules').callsFake(async rules => {
      await db.saveRegistration(owner(), { externalUserId: 'refreshed', priceAlertsEnabled: false });
      return original(rules);
    });
    const w = worker();
    await w.poll(); expect(sent.length).to.equal(0);
    expect((await db.getRule(owner(), asset.assetKey)).nextEligibleAt).to.equal(0);
    read.restore(); await db.saveRegistration(owner(), { priceAlertsEnabled: true });
    await w.poll(); expect(sent[0].externalUserId).to.equal('refreshed');
  });

  it('skips stale push-off analytics if another worker has already reserved the same rule', async () => {
    await register(owner(), { pushEnabled: false });
    await rule();
    const analytics = new PriceAlertAnalytics();
    const track = sinon.spy(analytics, 'track');
    const sender = new PriceAlertDelivery(options(), braze);
    const push = sinon.stub().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
    sender.request = push as unknown as typeof sender.request;
    const staleWorker = new PriceAlertWorker(db, provider, sender, options(), analytics);
    const otherWorker = new PriceAlertWorker(storage.priceAlerts, provider, sender, options(), analytics);
    const mark = db.markSuppressed.bind(db);
    // Hold the first worker between reading the old preference and writing the suppression.
    sinon.stub(db, 'markSuppressed').callsFake(async (candidate, at) => {
      await service.register(owner(), { pushEnabled: true });
      await otherWorker.poll();
      return mark(candidate, at);
    });
    expect(await staleWorker.poll()).to.equal('complete');
    expect(push.callCount).to.equal(1);
    expect(track.getCalls().map(call => call.args[2] ?? 'accepted')).to.deep.equal(['accepted']);
    const stored = await db.getRule(owner(), asset.assetKey);
    expect(stored.lastSuppressedAt).to.equal(undefined);
    expect(stored.nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
  });

  it('allows suppression at cooldown expiry and immediate delivery after push resumes', async () => {
    await register(owner(), { pushEnabled: false });
    const stored = await rule();
    await db.reserve(stored, observation(), now, randomUUID());
    clock.tick(PRICE_ALERT_COOLDOWN_MS - 1);
    expect(await db.markSuppressed(stored, Date.now())).to.equal(false);
    clock.tick(1);
    await worker().poll();
    expect((await db.getRule(owner(), asset.assetKey)).lastSuppressedAt).to.equal(Date.now());
    expect(sent).to.be.empty;
    await service.register(owner(), { pushEnabled: true });
    await worker().poll();
    expect(sent).to.have.length(1);
  });

  it('reports one accepted trigger and suppressed rules without repeating them every poll', async () => {
    const opts = options();
    const analytics = new PriceAlertAnalytics(tracking);
    const track = sinon.stub().callsFake((req, done) => done(null, { statusCode: 201 }, {
      message: 'success', events_processed: req.body.events.length
    }));
    analytics.request = track as unknown as typeof analytics.request;
    const sender = new PriceAlertDelivery(opts, braze);
    const push = sinon.stub().callsFake((_opts, done) => done(null, { statusCode: 201 }, { message: 'success' }));
    sender.request = push as unknown as typeof sender.request;
    const makeWorker = () => new PriceAlertWorker(storage.priceAlerts, provider, sender, opts, analytics);
    for (const id of ['a', 'b']) { await register(id, registerBody); await rule(id); }
    await register('paused', { priceAlertsEnabled: false }); await rule('paused');
    await register('off', { pushEnabled: false }); await rule('off');
    await register('below'); await rule('below', 'USD', 20);
    prices.callsFake(async () => market(-10.2));
    await Promise.all([makeWorker().poll(), makeWorker().poll()]);
    clock.tick(60_000);
    await makeWorker().poll();
    expect(push.callCount).to.equal(1);
    expect(push.firstCall.args[0].url).to.equal('https://braze.invalid/relay/messages/send');
    expect(push.firstCall.args[0].headers.Authorization).to.equal('Bearer push-key');
    expect(push.firstCall.args[0].body.external_user_ids).to.deep.equal(['braze-profile']);
    const messages = push.firstCall.args[0].body.messages;
    const link = new URL(messages.android_push.custom_uri);
    expect(Object.fromEntries(link.searchParams)).to.deep.equal({
      currencyAbbreviation: 'btc', notification_type: 'price_alert', code: 'USD',
      thresholdPct: '5', direction: 'down', sentAt: String(now)
    });
    expect(messages.apple_push.extra.sentAt).to.equal(now);
    const events = track.getCalls().flatMap(call => call.args[0].body.events);
    expect(JSON.stringify(events)).not.to.contain(device);
    expect(track.firstCall.args[0]).to.include({ method: 'POST', url: 'https://events.invalid/analytics/users/track' });
    expect(track.firstCall.args[0].headers.Authorization).to.equal('Bearer events-key');
    expect(events).to.have.length(4);
    for (const event of events) {
      expect(event).to.have.keys('name', 'external_id', 'time', '_update_existing_only', 'properties');
      expect(event).to.include({
        name: 'BitPay App - Price Alert Triggered', time: new Date(now).toISOString(), _update_existing_only: true
      });
      expect(event.properties).to.include({ coin: 'btc', threshold_pct: 5, direction: 'down', pct_change: -10.2 });
    }
    expect(events.filter(event => !event.properties.suppressed).map(event => event.external_id))
      .to.deep.equal(['braze-profile']);
    expect(events.filter(event => event.properties.suppressed).map(event => event.properties.suppression_reason).sort())
      .to.deep.equal(['price_alerts_off', 'push_off', 'rate_limit']);
    await register('paused');
    await makeWorker().poll();
    expect(push.callCount).to.equal(2);
    const resumed = track.lastCall.args[0].body.events[0];
    expect(resumed.external_id).to.equal('profile-paused');
    expect(resumed.properties.suppressed).to.equal(false);
  });

  it('tracks each accepted recipient but never treats rejected or unknown Braze responses as sends', async () => {
    const opts = options();
    const analytics = new PriceAlertAnalytics(tracking);
    const track = sinon.stub().throws(new Error('analytics unavailable for events-key'));
    analytics.request = track as unknown as typeof analytics.request;
    const warn = sinon.stub(logger, 'warn');
    const sender = new PriceAlertDelivery(opts, braze);
    const push = sinon.stub();
    push.onFirstCall().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
    push.onSecondCall().callsArgWith(1, null, { statusCode: 400 }, { message: 'rejected' });
    push.onThirdCall().callsArgWith(1, new Error('timeout'));
    sender.request = push as unknown as typeof sender.request;
    const w = new PriceAlertWorker(db, provider, sender, opts, analytics);
    await register('a'); await rule('a');
    await register('b', { brazeDeviceId: otherDevice }); await rule('b');
    expect(await w.poll()).to.equal('complete');
    for (const id of ['c', 'd']) {
      await register(id); await rule(id);
      expect(await w.poll()).to.equal('complete');
    }
    expect(push.callCount).to.equal(3);
    expect(push.firstCall.args[0].body.external_user_ids.slice().sort()).to.deep.equal(['profile-a', 'profile-b']);
    expect(track.callCount).to.equal(1);
    const events = track.firstCall.args[0].body.events;
    expect(events.map(e => e.external_id).sort()).to.deep.equal(['profile-a', 'profile-b']);
    expect(events[0].properties).to.include({ suppressed: false, direction: 'up', pct_change: 10.2 });
    expect(warn.callCount).to.equal(1);
    expect(JSON.stringify(warn.firstCall.args)).not.to.match(/events-key|profile-/);
  });

  it('logs only non-identifying event properties when the analytics key is absent', async () => {
    const analytics = new PriceAlertAnalytics();
    const http = sinon.stub();
    analytics.request = http as unknown as typeof analytics.request;
    const token = { ...asset, symbol: 'USDC', coin: undefined };
    analytics.track({ rule: await rule(owner(), 'USD', 5, token), observation: observation(), externalUserId: 'private-profile' }, now);
    analytics.flush();
    expect(http.called).to.equal(false);
    const log = (logger.info as sinon.SinonStub).lastCall.args;
    expect(log[1]).to.equal('BitPay App - Price Alert Triggered');
    expect(log[2]).to.deep.equal({ coin: 'usdc', threshold_pct: 5, direction: 'up', pct_change: 10.2, suppressed: false });
  });

  it('rejects stale/invalid parts while reserving healthy observations from a partial response', async () => {
    for (const code of ['USD', 'EUR', 'COP']) { await register(code); await rule(code, code); }
    prices.resolves({ bitcoin: { usd: 100, usd_24h_change: null, eur: 90, eur_24h_change: -6, last_updated_at: now / 1000 } });
    await worker().poll();
    expect(sent.map(item => item.rule.code)).to.deep.equal(['EUR']);
    expect((await db.getRule('USD', asset.assetKey)).nextEligibleAt).to.equal(0);
    expect((await db.getRule('COP', asset.assetKey)).nextEligibleAt).to.equal(0);
    prices.resolves(market()); clock.tick(300001);
    await worker().poll(); expect(sent.length).to.equal(1);
  });

  it('retains and sends prior reservations when the next page goes stale', async () => {
    for (let i = 0; i < 3; i++) { await register('owner' + i); await rule('owner' + i); }
    const original = db.registrationsForRules.bind(db);
    let pages = 0;
    sinon.stub(db, 'registrationsForRules').callsFake(async rules => {
      if (++pages === 2) clock.tick(300001);
      return original(rules);
    });
    const w = worker(); w.pageSize = 1;
    await w.poll(); expect(sent.length).to.equal(1);
    expect(await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_RULES).countDocuments({ nextEligibleAt: now + PRICE_ALERT_COOLDOWN_MS })).to.equal(1);
    await w.poll(); expect(sent.length).to.equal(3);
  });

  it('a reservation made before an abrupt process exit is never recovered or released', async () => {
    await register(); const stored = await rule();
    expect(await db.reserve(stored, observation(), now, randomUUID())).to.equal(true);
    // No send occurs, as if the process died immediately after Mongo acknowledged.
    await worker().poll(); expect(sent.length).to.equal(0);
    clock.tick(PRICE_ALERT_COOLDOWN_MS); await worker().poll(); expect(sent.length).to.equal(1);
  });

  it('releases a rejected alert and checks the current threshold before sending on a later poll', async () => {
    await register(); await rule();
    const sender = new PriceAlertDelivery(options(), braze);
    const http = sinon.stub();
    http.onFirstCall().callsArgWith(1, null, { statusCode: 400 }, { message: 'invalid campaign' });
    http.onSecondCall().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
    sender.request = http as unknown as typeof sender.request;
    const w = new PriceAlertWorker(db, provider, sender, options());
    expect(await w.poll()).to.equal('complete');
    expect((await db.getRule(owner(), asset.assetKey)).nextEligibleAt).to.equal(0);
    await rule(owner(), 'USD', 20);
    await w.poll();
    expect(http.callCount).to.equal(1);
    prices.resolves(market(21));
    expect(await w.poll()).to.equal('complete');
    expect(http.callCount).to.equal(2);
    expect(http.lastCall.args[0].body.messages.apple_push.extra.thresholdPct).to.equal(20);
    expect((await db.getRule(owner(), asset.assetKey)).nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
  });

  describe('rolling delivery across markets', () => {
    const deviceFor = (i: number) => 'da85e543-cfc3-4abe-a118-' + i.toString().padStart(12, '0');
    const seed = async (counts: number[]) => {
      const ids = counts.map((_, i) => 'market' + i.toString().padStart(3, '0'));
      prices.callsFake(async requested => Object.fromEntries(requested.map(id => [id, market().bitcoin])));
      let index = 0;
      for (const [i, count] of counts.entries()) {
        for (let n = 0; n < count; n++) {
          const id = String(++index);
          await register(id, { brazeDeviceId: deviceFor(index) });
          await rule(id, 'USD', 5, { ...asset, providerId: ids[i], assetKey: ids[i] });
        }
      }
    };

    // The worker scans by hashed rule ID, independently of insertion order.
    async function pauseRange(total: number, start: number, count: number) {
      const rows = await db.candidates({ ...observation(), providerId: 'market000' }, now, undefined, undefined, total);
      const owners = rows.slice(start, start + count).map(row => row.alertSetId);
      await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_REGISTRATIONS)
        .updateMany({ _id: { $in: owners } }, { $set: { priceAlertsEnabled: false } });
      return rows;
    }

    // Hold the actual sender's HTTP callbacks. A destination claim resolves before the
    // next event-loop turn, so the worker has enqueued it when the test resumes.
    function holdPushes(overrides = {}) {
      // Default to individual callbacks for tests that release one delivery slot at a time.
      const opts = priceAlertOptions({ brazeBatchSize: 1, ...overrides });
      const sender = new PriceAlertDelivery(opts, braze);
      const pending: Array<(statusCode?: number, headers?: Record<string, string>) => void> = [];
      let hold = true;
      const http = sinon.stub().callsFake((_request, cb) => {
        const finish = (statusCode = 201, headers?: Record<string, string>) =>
          cb(null, { statusCode, headers }, { message: statusCode === 201 ? 'success' : 'rejected' });
        if (hold) pending.push(finish);
        else finish();
      });
      sender.request = http as unknown as typeof sender.request;
      const claim = db.reserveDestination.bind(db);
      const claims = sinon.stub(db, 'reserveDestination').callsFake(claim);
      const afterClaim = (n: number) => new Promise<void>(resolveClaim => {
        claims.onCall(n - 1).callsFake(async (...args) => {
          const result = await claim(...args);
          setImmediate(resolveClaim);
          return result;
        });
      });
      const releaseAll = () => {
        hold = false;
        for (const accept of pending.splice(0)) accept();
      };
      const analytics = new PriceAlertAnalytics();
      const track = sinon.spy(analytics, 'track');
      const flush = sinon.spy(analytics, 'flush');
      const w = new PriceAlertWorker(db, provider, sender, opts, analytics);
      return { w, http, claims, pending, afterClaim, releaseAll, track, flush };
    }

    describe('batched device delivery', () => {
      it('tracks the remaining recipients when the first event in an accepted batch throws', async () => {
        await seed([3]);
        const opts = priceAlertOptions({ brazeBatchWaitMs: 60_000 });
        const sender = new PriceAlertDelivery(opts, braze);
        const http = sinon.stub().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
        sender.request = http as unknown as typeof sender.request;
        const analytics = new PriceAlertAnalytics();
        const track = sinon.stub(analytics, 'track');
        track.onFirstCall().throws(new Error('tracking unavailable'));
        const w = new PriceAlertWorker(db, provider, sender, opts, analytics);
        expect(await w.poll()).to.equal('complete');
        expect(http.calledOnce).to.equal(true);
        expect(track.getCalls().map(call => call.args[0].externalUserId)).to.deep.equal(http.firstCall.args[0].body.external_user_ids);
        expect(track.callCount).to.equal(3);
        expect((logger.error as sinon.SinonStub).called).to.equal(false);
      });

      it('fills four 50-pair requests across market turns and preserves per-device cooldowns and analytics', async () => {
        await seed([205]);
        const { w, http, claims, pending, afterClaim, releaseAll, track, flush } = holdPushes({
          brazeBatchSize: options().brazeBatchSize, brazeBatchWaitMs: 60_000
        });
        const full = afterClaim(200);
        const polling = w.poll();
        try {
          await full;
          expect(http.callCount).to.equal(4);
          expect(pending).to.have.length(4);
          expect(claims.callCount).to.equal(200);
          expect(track.called).to.equal(false);
          expect(flush.called).to.equal(false);
        } finally {
          releaseAll();
          await polling;
        }
        expect(await polling).to.equal('complete');
        const requests = http.getCalls().map(call => call.args[0].body);
        expect(requests.map(req => req.external_user_ids.length)).to.deep.equal([50, 50, 50, 50, 5]);
        for (const { messages, external_user_ids } of requests) {
          const targets = external_user_ids.map(user => pairHash(user, deviceFor(Number(user.slice('profile-'.length)))));
          expect(messages.apple_push.alert.body.match(/[a-f0-9]{64}/g)).to.deep.equal(targets);
          expect(messages.android_push.alert).to.equal(messages.apple_push.alert.body);
        }
        expect(new Set(requests.flatMap(req => req.external_user_ids)).size).to.equal(205);
        expect(track.callCount).to.equal(205);
        expect(flush.calledOnce && flush.calledAfter(track)).to.equal(true);
        expect(await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_DELIVERIES).countDocuments({})).to.equal(205);
        await w.poll();
        expect(http.callCount).to.equal(5);
        expect(claims.callCount).to.equal(205);
      });

      it('targets both eligible devices of a shared profile and suppresses a duplicate app registration', async () => {
        for (const [id, brazeDeviceId] of [['one', device], ['two', otherDevice], ['duplicate', device]]) {
          await register(id, { ...registerBody, brazeDeviceId });
          await rule(id);
        }
        const { w, http, track, releaseAll } = holdPushes({ brazeBatchSize: 50 });
        releaseAll();
        expect(await w.poll()).to.equal('complete');
        expect(http.callCount).to.equal(1);
        const { messages, external_user_ids } = http.firstCall.args[0].body;
        expect(external_user_ids).to.deep.equal([registerBody.externalUserId]);
        expect(messages.android_push.alert.match(/[a-f0-9]{64}/g)).to.have.members(
          [device, otherDevice].map(id => pairHash(registerBody.externalUserId, id)));
        const events = track.getCalls();
        expect(events.map(call => call.args[0].rule.alertSetId)).to.have.members(['one', 'two', 'duplicate']);
        const accepted = events.filter(call => !call.args[2]);
        expect(accepted).to.have.length(2);
        expect(accepted.map(call => call.args[0].rule.alertSetId)).to.include('two');
        expect(events.filter(call => call.args[2] === 'rate_limit')).to.have.length(1);
      });

      it('counts failed requests, probes with exactly one device and resumes batching after acceptance', async () => {
        await seed([25]);
        const { w, http, track, claims, afterClaim, releaseAll } = holdPushes({ brazeBatchSize: 3 });
        for (let i = 0; i < 6; i++) http.onCall(i).callsArgWith(1, null, { statusCode: 503 });
        expect(await w.poll()).to.equal('paused');
        expect(http.callCount).to.equal(5);
        expect(claims.callCount).to.equal(15);
        clock.tick(60_000);
        expect(await w.poll()).to.equal('paused');
        expect(claims.callCount).to.equal(16);
        expect(track.called).to.equal(false);
        clock.tick(60_000);
        const probe = afterClaim(17);
        const polling = w.poll();
        try {
          await probe;
          expect(claims.callCount).to.equal(17);
          expect(http.callCount).to.equal(7);
          expect(http.lastCall.args[0].body.external_user_ids).to.have.length(1);
        } finally {
          releaseAll();
          await polling;
        }
        expect(await polling).to.equal('complete');
        const profiles = http.getCalls().map(call => call.args[0].body.external_user_ids);
        expect(profiles.map(ids => ids.length)).to.deep.equal([3, 3, 3, 3, 3, 1, 1, 3, 3, 2]);
        expect(new Set(profiles.flat()).size).to.equal(25);
        expect(track.callCount).to.equal(9);
      });

      it('flushes a partial batch when the next reservation fails', async () => {
        await seed([50]);
        const original = db.reserve.bind(db);
        const reserve = sinon.stub(db, 'reserve').callsFake(original);
        reserve.onCall(47).rejects(new Error('reservation write failed'));
        const { w, http, track, claims, releaseAll } = holdPushes({ brazeBatchSize: 50, brazeBatchWaitMs: 60_000 });
        releaseAll();
        expect(await w.poll()).to.equal('error');
        expect(reserve.callCount).to.equal(48);
        expect(http.callCount).to.equal(1);
        expect(http.firstCall.args[0].body.external_user_ids).to.deep.equal(claims.getCalls().map(call => call.args[0]));
        expect(track.callCount).to.equal(47);
      });
    });

    describe('cooldown recovery', () => {
      it('defers rejected rules moved to a later currency market until the next poll', async () => {
        for (const id of ['a', 'b', 'other']) {
          await register(id);
          await rule(id, id === 'other' ? 'USD' : 'EUR');
        }
        prices.callsFake(async () => ({ bitcoin: { ...market().bitcoin, eur: 90, eur_24h_change: 8 } }));
        const { w, http, claims, pending, afterClaim, releaseAll, track } = holdPushes({
          brazeBatchSize: 2, brazeBatchWaitMs: 60_000, maxOutstandingDeliveries: 2, maxCandidatesPerMarket: 2
        });
        w.pageSize = 1;
        // Keep the USD scan waiting for the EUR batch to release both delivery slots.
        const ready = afterClaim(2);
        const polling = w.poll();
        try {
          await ready;
          expect(http.firstCall.args[0].body.messages.apple_push.extra.code).to.equal('EUR');
          await rule('a', 'USD');
          await rule('b', 'USD');
          pending.shift()(400);
        } finally {
          releaseAll();
          await polling;
        }
        expect(await polling).to.equal('complete');
        expect(prices.callCount).to.equal(1);
        expect(claims.callCount).to.equal(3);
        expect(http.callCount).to.equal(2);
        expect(http.secondCall.args[0].body.external_user_ids).to.deep.equal(['profile-other']);
        expect(track.callCount).to.equal(1);

        clock.tick(options().pollIntervalMs);
        expect(await w.poll()).to.equal('complete');
        expect(prices.callCount).to.equal(2);
        expect(http.callCount).to.equal(3);
        expect(http.thirdCall.args[0].body.external_user_ids).to.have.members(['profile-a', 'profile-b']);
        expect(http.thirdCall.args[0].body.messages.apple_push.extra.code).to.equal('USD');
        expect(track.callCount).to.equal(3);
      });

      it('retries only the rejected batch and protects later claims with the same timestamp and quote', async () => {
        await seed([6]);
        const { w, http, track, releaseAll } = holdPushes({ brazeBatchSize: 2, maxOutstandingDeliveries: 2 });
        const release = sinon.spy(db, 'releaseReservations');
        releaseAll();
        http.onFirstCall().callsArgWith(1, null, { statusCode: 400 });
        http.onSecondCall().callsArgWith(1, null, { statusCode: 201 }, { message: 'success', errors: ['recipient issue'] });
        http.onThirdCall().callsArgWith(1, new Error('timeout'));
        expect(await w.poll()).to.equal('complete');
        expect(http.callCount).to.equal(3);
        expect(track.callCount).to.equal(2);
        expect(release.calledOnce).to.equal(true);
        const rejected = release.firstCall.args[0];
        expect(rejected.map(item => item.externalUserId)).to.deep.equal(http.firstCall.args[0].body.external_user_ids);
        expect(new Set(rejected.map(item => item.reservationId)).size).to.equal(2);

        expect(await w.poll()).to.equal('complete');
        expect(http.callCount).to.equal(4);
        expect(http.lastCall.args[0].body.external_user_ids).to.deep.equal(http.firstCall.args[0].body.external_user_ids);
        expect(track.callCount).to.equal(4);
        // Replay an old release after another attempt succeeded, without advancing the clock.
        await db.releaseReservations(rejected);
        expect(await w.poll()).to.equal('idle');
        for (const item of rejected) {
          expect(await db.reserveDestination(item.externalUserId, item.brazeDeviceId, item.rule.assetKey, now, randomUUID()))
            .to.equal(false);
        }
      });

      it('preserves reservations made by a second worker when a rejection arrives after expiry', async () => {
        await seed([1]);
        const { w, pending, afterClaim, releaseAll } = holdPushes();
        const ready = afterClaim(1);
        const poll = w.poll();
        try {
          await ready;
          clock.tick(PRICE_ALERT_COOLDOWN_MS);
          expect(await worker().poll()).to.equal('complete');
          expect(sent).to.have.length(1);
          pending.shift()(404);
        } finally {
          releaseAll();
          await poll;
        }
        expect((await db.getRule('1', 'market000')).nextEligibleAt).to.equal(Date.now() + PRICE_ALERT_COOLDOWN_MS);
        expect(await db.reserveDestination('profile-1', deviceFor(1), 'market000', Date.now(), randomUUID())).to.equal(false);
      });

      it('releases the original destination and preserves edits made while a send is in flight', async () => {
        await seed([1]);
        const { w, pending, afterClaim, releaseAll } = holdPushes();
        const ready = afterClaim(1);
        const poll = w.poll();
        try {
          await ready;
          await register('1', { brazeDeviceId: otherDevice });
          await rule('1', 'EUR', 20, { ...asset, assetKey: 'market000', providerId: 'market000' });
          await db.disableRule('1', 'market000');
          expect(await db.reserveDestination('profile-1', otherDevice, 'market000', now, randomUUID())).to.equal(true);
          pending.shift()(400);
        } finally {
          releaseAll();
          await poll;
        }
        expect(await db.getRule('1', 'market000')).to.include({ thresholdPct: 20, code: 'EUR', enabled: false, nextEligibleAt: 0 });
        expect(await db.reserveDestination('profile-1', deviceFor(1), 'market000', now, randomUUID())).to.equal(true);
        expect(await db.reserveDestination('profile-1', otherDevice, 'market000', now, randomUUID())).to.equal(false);
      });

      it('stops new reservations when a release fails and drains the pending requests', async () => {
        await seed([10]);
        const { w, http, pending, afterClaim, releaseAll, claims } = holdPushes({ maxOutstandingDeliveries: 2 });
        sinon.stub(db, 'releaseReservations').rejects(new Error('write concern timeout'));
        const ready = afterClaim(2);
        const poll = w.poll();
        try {
          await ready;
          pending.shift()(400);
          await new Promise(resolve => setImmediate(resolve));
        } finally {
          releaseAll();
          await poll;
        }
        expect(await poll).to.equal('error');
        expect(http.callCount).to.equal(2);
        expect(claims.callCount).to.equal(2);
      });
    });

    describe('Braze circuit breaker', () => {
      for (const statusCode of [401, 403, 429]) {
        it(`pauses all markets immediately on ${statusCode} and restores the rejected alert`, async () => {
          await seed([6, 6]);
          const { w, http, claims, track } = holdPushes();
          http.callsFake((_req, cb) => cb(null, { statusCode }, { message: 'rejected' }));
          expect(await w.poll()).to.equal('paused');
          clock.tick(59_999);
          expect(await w.poll()).to.equal('paused');
          expect(prices.callCount).to.equal(1);
          expect(claims.callCount).to.equal(1);
          expect(http.callCount).to.equal(1);
          expect(track.called).to.equal(false);
          expect(await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_RULES)
            .countDocuments({ nextEligibleAt: 0 })).to.equal(12);
        });
      }

      for (const [retryAfter, delay] of [
        ['125', 125_000], [new Date(now + 90_000).toUTCString(), 90_000], ['2', 60_000], ['invalid', 60_000]
      ] as const) {
        it(`uses the longer of the minimum delay and Retry-After ${retryAfter}`, async () => {
          await seed([2]);
          const { w, http, releaseAll } = holdPushes({ brazeFailureThreshold: 1 });
          releaseAll();
          http.onFirstCall().callsFake((_req, cb) => cb(null, {
            statusCode: 503, headers: { 'retry-after': retryAfter, 'x-ratelimit-reset': String(now / 1000 + 3600) }
          }));
          expect(await w.poll()).to.equal('paused');
          clock.tick(delay - 1);
          expect(await w.poll()).to.equal('paused');
          clock.tick(1);
          expect(await w.poll()).to.equal('complete');
          expect(http.callCount).to.equal(2);
        });
      }

      it('retains an earlier retry deadline across consecutive failures without pausing prematurely', async () => {
        await seed([4]);
        const { w, http, claims, releaseAll } = holdPushes();
        releaseAll();
        http.onFirstCall().callsFake((_req, cb) => cb(null, { statusCode: 503, headers: { 'retry-after': '180' } }));
        for (let i = 1; i < 5; i++) http.onCall(i).callsFake((_req, cb) => cb(null, { statusCode: 503 }));
        expect(await w.poll()).to.equal('complete');
        clock.tick(10_000);
        await seed([6]);
        expect(await w.poll()).to.equal('paused');
        expect(claims.callCount).to.equal(5);
        clock.tick(169_999);
        expect(await w.poll()).to.equal('paused');
        clock.tick(1);
        expect(await w.poll()).to.equal('complete');
        expect(claims.callCount).to.equal(6);
      });

      for (const statusCode of [400, 404, 200]) {
        it(`pauses after five HTTP ${statusCode} batches without a success acknowledgment`, async () => {
          await seed([12]);
          const { w, http, claims, track } = holdPushes({ brazeBatchSize: 2, maxOutstandingDeliveries: 2 });
          http.callsFake((_req, cb) => cb(null, { statusCode }, { message: 'rejected' }));
          expect(await w.poll()).to.equal('paused');
          expect(http.callCount).to.equal(5);
          expect(claims.callCount).to.equal(10);
          expect(track.called).to.equal(false);
          expect(await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_RULES)
            .countDocuments({ nextEligibleAt: 0 })).to.equal(statusCode === 200 ? 2 : 12);
        });
      }

      it('resets consecutive failures on acceptance, including success with nonfatal errors', async () => {
        await seed([4]);
        const { w, http, claims } = holdPushes({ maxOutstandingDeliveries: 1 });
        http.callsFake((_req, cb) => cb(null, { statusCode: 503 }));
        expect(await w.poll()).to.equal('complete');
        expect(claims.callCount).to.equal(4);
        await seed([20]);
        http.onCall(4).callsFake((_req, cb) => cb(null, { statusCode: 201 }, { message: 'success' }));
        http.onCall(9).callsFake((_req, cb) => cb(null, { statusCode: 201 }, { message: 'success', errors: ['recipient issue'] }));
        http.onCall(10).callsFake((_req, cb) => cb(new Error('timeout')));
        http.onCall(11).throws(new Error('network unavailable'));
        http.onCall(12).callsFake((_req, cb) => cb(null, { statusCode: 400 }));
        expect(await w.poll()).to.equal('paused');
        expect(claims.callCount).to.equal(15);
        expect(http.callCount).to.equal(15);
      });

      it('trips on the fifth consecutive failure even when the first four were in the previous poll', async () => {
        await seed([4]);
        const { w, http, claims } = holdPushes();
        http.callsFake((_req, cb) => cb(new Error('timeout')));
        expect(await w.poll()).to.equal('complete');
        await seed([10]);
        expect(await w.poll()).to.equal('paused');
        expect(claims.callCount).to.equal(5);
        expect(http.callCount).to.equal(5);
      });

      it('cancels queued sends when the circuit opens and honors a later 429 from an in-flight request', async () => {
        await seed([4, 4, 4]);
        const { w, http, claims, afterClaim, pending, releaseAll, track, flush } = holdPushes({
          maxOutstandingDeliveries: 8, brazeConcurrency: 2, maxReservationsPerMarket: 2
        });
        const full = afterClaim(8);
        const polling = w.poll();
        try {
          await full;
          expect(http.callCount).to.equal(2);
          pending.shift()(401);
          pending.shift()(429, { 'x-ratelimit-reset': String(now / 1000 + 90) });
        } finally {
          releaseAll();
          await polling;
        }
        expect(await polling).to.equal('paused');
        expect(claims.callCount).to.equal(8);
        expect(http.callCount).to.equal(2);
        expect(track.called).to.equal(false);
        expect(flush.callCount).to.equal(1);
        clock.tick(89_999);
        expect(await w.poll()).to.equal('paused');
        clock.tick(1);
        expect(await w.poll()).to.equal('complete');
        const attempted = http.getCalls().map(call => call.args[0].body.external_user_ids[0]);
        expect(attempted).to.have.length(14);
        expect(new Set(attempted.slice(2)).size).to.equal(12);
        expect(track.callCount).to.equal(12);
      });

      it('cancels all 196 queued devices on a 429 and keeps accepted and uncertain sends on cooldown', async () => {
        await seed(Array(200).fill(1));
        const { w, http, pending, afterClaim, releaseAll, track } = holdPushes({ brazeBatchSize: 50, brazeBatchWaitMs: 60_000 });
        const full = afterClaim(200);
        const polling = w.poll();
        try {
          await full;
          expect(http.callCount).to.equal(4);
          pending.shift()(429, { 'x-ratelimit-retry-after': '180' });
          pending.shift()(201);
          pending.shift()(503);
          pending.shift()(429, { 'x-ratelimit-retry-after': '90' });
        } finally {
          releaseAll();
          await polling;
        }
        expect(await polling).to.equal('paused');
        expect(http.callCount).to.equal(4);
        expect(track.callCount).to.equal(1);
        expect(await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_RULES)
          .countDocuments({ nextEligibleAt: 0 })).to.equal(198);
        clock.tick(179_999);
        expect(await w.poll()).to.equal('paused');
        clock.tick(1);
        expect(await w.poll()).to.equal('complete');
        const recipients = http.getCalls().map(call => call.args[0].body.external_user_ids[0]);
        expect(recipients.slice(4)).to.have.length(198);
        expect(recipients.slice(4)).not.to.include(recipients[1]);
        expect(recipients.slice(4)).not.to.include(recipients[2]);
        expect(new Set(recipients).size).to.equal(200);
        expect(track.callCount).to.equal(199);
      });

      it('cancels full and partial batches and a reservation that finishes after the pause', async () => {
        await seed([2, 2, 1, 1]);
        const { w, http, pending, releaseAll, track } = holdPushes({
          brazeBatchSize: 2, brazeConcurrency: 1, brazeBatchWaitMs: 60_000
        });
        // The first batch is in flight, the second is queued, and market002 is still filling.
        const reserve = db.reserve.bind(db);
        sinon.stub(db, 'reserve').callsFake(async (...args) => {
          const won = await reserve(...args);
          if (args[0].providerId === 'market003') {
            pending.shift()(429);
            releaseAll();
          }
          return won;
        });
        expect(await w.poll()).to.equal('paused');
        expect(http.callCount).to.equal(1);
        expect(track.called).to.equal(false);
        expect(await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_RULES)
          .countDocuments({ nextEligibleAt: 0 })).to.equal(6);
        expect(await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_DELIVERIES)
          .countDocuments({ expiresAt: { $gt: new Date(now) } })).to.equal(0);
      });

      it('stops dispatch after consecutive failures and reports a failed cancellation during drain', async () => {
        await seed([4]);
        const { w, http, pending, afterClaim, releaseAll } = holdPushes({
          brazeConcurrency: 1, brazeFailureThreshold: 1, maxOutstandingDeliveries: 4
        });
        const release = sinon.stub(db, 'releaseReservations').rejects(new Error('write concern timeout'));
        const full = afterClaim(4);
        const polling = w.poll();
        try {
          await full;
          pending.shift()(503);
        } finally {
          releaseAll();
          await polling;
        }
        expect(await polling).to.equal('error');
        expect(http.callCount).to.equal(1);
        expect(release.getCalls().flatMap(call => call.args[0])).to.have.length(3);
        expect(await w.poll()).to.equal('paused');
      });

      it('uses one fresh alert to probe, pauses on a failed probe and refreshes preferences after recovery', async () => {
        await seed([8]);
        const rows = await db.candidates({ ...observation(), providerId: 'market000' }, now, undefined, undefined, 8);
        const { w, http, claims, afterClaim, releaseAll } = holdPushes();
        const reserve = sinon.spy(db, 'reserve');
        http.onFirstCall().callsFake((_req, cb) => cb(null, { statusCode: 403 }));
        http.onSecondCall().callsFake((_req, cb) => cb(null, { statusCode: 503 }));
        expect(await w.poll()).to.equal('paused');
        clock.tick(60_000);
        prices.onSecondCall().resolves({ market000: market(1).bitcoin });
        expect(await w.poll()).to.equal('complete');
        expect(http.callCount).to.equal(1);
        expect(await w.poll()).to.equal('paused');
        expect(claims.callCount).to.equal(2);
        clock.tick(59_999);
        expect(await w.poll()).to.equal('paused');
        clock.tick(1);

        const probe = afterClaim(3);
        const polling = w.poll();
        try {
          await probe;
          expect(http.callCount).to.equal(3);
          expect(claims.callCount).to.equal(3);
          expect(reserve.callCount).to.equal(3);
          expect(await w.poll()).to.equal('idle');
          await db.saveRegistration(rows[3].alertSetId, { pushEnabled: false });
        } finally {
          releaseAll();
          await polling;
        }
        expect(await polling).to.equal('complete');
        // The first, rejected request is eligible again when the cursor wraps.
        expect(http.getCalls().map(call => call.args[0].body.external_user_ids[0]))
          .to.deep.equal(rows.filter((_, i) => i !== 3).concat(rows[0]).map(row => 'profile-' + row.alertSetId));
        expect((await db.getRule(rows[3].alertSetId, rows[3].assetKey)).nextEligibleAt).to.equal(0);
      });

      it('rechecks quote age before making more reservations after a successful probe', async () => {
        await seed([5]);
        const { w, http, claims, afterClaim, releaseAll } = holdPushes({ brazeRecoveryDelayMs: 2000 });
        http.onFirstCall().callsFake((_req, cb) => cb(null, { statusCode: 401 }));
        expect(await w.poll()).to.equal('paused');
        clock.tick(2000);
        const probe = afterClaim(2);
        const polling = w.poll();
        try {
          await probe;
          clock.tick(options().maxSourceAgeMs + 1);
        } finally {
          releaseAll();
          await polling;
        }
        expect(claims.callCount).to.equal(2);
        expect(await w.poll()).to.equal('complete');
        expect(claims.callCount).to.equal(6);
      });

      it('releases a rejected reservation even when the circuit opens during the final drain', async () => {
        await seed([1]);
        const { w, http, afterClaim, pending, releaseAll } = holdPushes();
        const reserved = afterClaim(1);
        const drained = new Promise<void>(resolveDrain => {
          const read = db.candidates.bind(db);
          sinon.stub(db, 'candidates').callsFake(async (...args) => {
            const result = await read(...args);
            if (!result.length) setImmediate(resolveDrain);
            return result;
          });
        });
        const polling = w.poll();
        try {
          await reserved;
          await drained;
          pending.shift()(429);
          expect(await polling).to.equal('paused');
        } finally {
          releaseAll();
        }
        expect((await db.getRule('1', 'market000')).nextEligibleAt).to.equal(0);
        clock.tick(60_000);
        expect(await w.poll()).to.equal('complete');
        expect(prices.callCount).to.equal(2);
        expect(http.callCount).to.equal(2);
        expect((await db.getRule('1', 'market000')).nextEligibleAt).to.equal(Date.now() + PRICE_ALERT_COOLDOWN_MS);
      });
    });

    it('yields to another market before slow suppression writes exhaust quote freshness', async () => {
      await seed([1000, 1]);
      await pauseRange(1000, 0, 1000);
      const quote = { ...market().bitcoin, last_updated_at: (now - options().maxSourceAgeMs + 5000) / 1000 };
      prices.resolves({ market000: quote, market001: quote });
      const mark = db.markSuppressed.bind(db);
      const suppressed = sinon.stub(db, 'markSuppressed').callsFake(async (candidate, at) => {
        clock.tick(6);
        return mark(candidate, at);
      });
      const reserve = sinon.spy(db, 'reserve');
      expect(await worker().poll()).to.equal('complete');
      expect(sent.map(item => item.rule.providerId)).to.deep.equal(['market001']);
      expect(reserve.firstCall.args[2] - now).to.equal(600);
      expect(suppressed.callCount).to.equal(834);
      expect(prices.callCount).to.equal(1);
    });

    it('counts every candidate and wraps a paused market only once across capped turns', async () => {
      await seed([7, 1]);
      const rows = await pauseRange(7, 0, 7);
      const { w, claims, releaseAll } = holdPushes({ maxCandidatesPerMarket: 2 });
      releaseAll();
      (w as any).positions.set('market000:USD', rows[4]._id);
      const mark = db.markSuppressed.bind(db);
      const visited: string[] = [];
      sinon.stub(db, 'markSuppressed').callsFake(async (candidate, at) => {
        if (visited.length >= rows.length) throw new Error('Repeated a candidate');
        visited.push(candidate._id);
        return mark(candidate, at);
      });
      const turns: string[] = [];
      const read = db.registrationsForRules.bind(db);
      sinon.stub(db, 'registrationsForRules').callsFake(async batch => {
        turns.push(batch[0].providerId);
        return read(batch);
      });
      expect(await w.poll()).to.equal('complete');
      expect(turns.slice(0, 2)).to.deep.equal(['market000', 'market001']);
      expect(visited).to.deep.equal(rows.slice(5).concat(rows.slice(0, 5)).map(row => row._id));
      expect(claims.callCount).to.equal(1);
      expect(prices.callCount).to.equal(1);
    });

    it('reaches the next market when tracking a destination cooldown throws', async () => {
      await seed([1, 1]);
      await db.reserveDestination('profile-1', deviceFor(1), 'market000', now, randomUUID());
      const analytics = new PriceAlertAnalytics();
      const track = sinon.stub(analytics, 'track').throws(new Error('tracking unavailable'));
      const w = new PriceAlertWorker(db, provider, delivery, options(), analytics);
      expect(await w.poll()).to.equal('complete');
      expect(track.firstCall.args[2]).to.equal('rate_limit');
      expect(sent.map(item => item.rule.providerId)).to.deep.equal(['market001']);
      expect((logger.info as sinon.SinonStub).lastCall.args[1]).to.deep.equal({ destination_cooldown: 1, analytics_error: 1 });
    });

    it('continues past a suppression analytics error after a successful database write', async () => {
      await seed([1, 1]);
      await pauseRange(1, 0, 1);
      const analytics = new PriceAlertAnalytics();
      sinon.stub(analytics, 'track').onFirstCall().throws(new Error('tracking unavailable'));
      const w = new PriceAlertWorker(db, provider, delivery, options(), analytics);
      expect(await w.poll()).to.equal('complete');
      expect(sent.map(item => item.rule.providerId)).to.deep.equal(['market001']);
      expect((await db.getRule('1', 'market000')).lastSuppressedAt).to.equal(now);
    });

    it('reads 1,000 paused rules in bulk with one market reservation left and reaches the next market', async () => {
      await seed([1047, 1]);
      await pauseRange(1047, 47, 1000);
      const suppressed = sinon.spy(db, 'markSuppressed');
      const candidates = db.candidates.bind(db);
      const registrations = db.registrationsForRules.bind(db);
      let reads = 0;
      const read = () => { reads++; clock.tick(5); };
      sinon.stub(db, 'candidates').callsFake(async (...args) => {
        if (args[0].providerId === 'market000') read();
        return candidates(...args);
      });
      sinon.stub(db, 'registrationsForRules').callsFake(async rows => {
        if (rows[0].providerId === 'market000') read();
        return registrations(rows);
      });
      // Five seconds of freshness remain for both markets.
      const quote = { ...market().bitcoin, last_updated_at: (now - options().maxSourceAgeMs + 5000) / 1000 };
      prices.resolves({ market000: quote, market001: quote });
      expect(await worker().poll()).to.equal('complete');
      // The first 100-candidate turn reads 48, 48 and 4. Ten more pages plus one terminal read follow.
      expect(reads).to.be.at.most(27);
      expect(suppressed.callCount).to.equal(1000);
      expect(sent).to.have.length(48);
      expect(sent[47].rule.providerId).to.equal('market001');
    });

    it('buffers a dense rule page across waits and only reserves the last free slot', async () => {
      await seed([149]);
      // The first registration batch fills 47 slots. The next one-row lookup is paused.
      const rows = await pauseRange(149, 47, 2);
      const candidates = sinon.spy(db, 'candidates');
      const registrations = sinon.spy(db, 'registrationsForRules');
      const reserve = sinon.spy(db, 'reserve');
      const { w, http, claims, afterClaim, pending, releaseAll } = holdPushes({
        maxReservationsPerMarket: 200, maxOutstandingDeliveries: 48, brazeConcurrency: 4
      });
      const full = afterClaim(48);
      const oneMore = afterClaim(49);
      const polling = w.poll();
      try {
        await full;
        expect(candidates.getCalls().map(call => call.args[4])).to.deep.equal([100]);
        expect(registrations.getCalls().map(call => call.args[0].length)).to.deep.equal([48, 1, 4]);
        expect(reserve.callCount).to.equal(48);
        expect(claims.callCount).to.equal(48);
        expect(pending).to.have.length(4);
        expect((await db.getRule(rows[50].alertSetId, rows[50].assetKey)).nextEligibleAt).to.equal(0);
        pending.pop()();
        await oneMore;
        expect(candidates.callCount).to.equal(1);
        expect(registrations.lastCall.args[0].map(row => row._id)).to.deep.equal([rows[50]._id]);
        expect(reserve.callCount).to.equal(49);
        expect(claims.callCount).to.equal(49);
      } finally {
        releaseAll();
        await polling;
      }
      expect(await polling).to.equal('complete');
      expect((await Promise.all(candidates.returnValues)).map(page => page.length)).to.deep.equal([100, 49, 0]);
      const eligible = rows.slice(0, 47).concat(rows.slice(49));
      expect(reserve.getCalls().map(call => call.args[0]._id)).to.deep.equal(eligible.map(row => row._id));
      expect(http.getCalls().map(call => call.args[0].body.external_user_ids[0]))
        .to.deep.equal(eligible.map(row => 'profile-' + row.alertSetId));
    });

    it('derives the initial buffer from the market limit even with a single delivery slot', async () => {
      await seed([25]);
      const candidates = sinon.spy(db, 'candidates');
      const registrations = sinon.spy(db, 'registrationsForRules');
      const { w, http, releaseAll } = holdPushes({ maxReservationsPerMarket: 12, maxOutstandingDeliveries: 1 });
      releaseAll();
      expect(await w.poll()).to.equal('complete');
      const pages = await Promise.all(candidates.returnValues);
      expect(pages.filter(page => page.length).map(page => page.length)).to.deep.equal([12, 12, 1]);
      expect(pages.flat()).to.have.length(25);
      expect(registrations.callCount).to.equal(25);
      expect(http.callCount).to.equal(25);
    });

    it('grows read-ahead from the market limit when the delivery pool has spare capacity', async () => {
      await seed([42]);
      await pauseRange(42, 0, 41);
      const registrations = sinon.spy(db, 'registrationsForRules');
      const { w, http, releaseAll } = holdPushes({ maxReservationsPerMarket: 2, maxOutstandingDeliveries: 48 });
      releaseAll();
      expect(await w.poll()).to.equal('complete');
      expect(registrations.getCalls().map(call => call.args[0].length)).to.deep.equal([2, 8, 32]);
      expect(http.callCount).to.equal(1);
    });

    it('bounds reads for alternating rules with one reservation per turn and preserves eligibility on resume', async () => {
      await seed([500]);
      const rows = await db.candidates({ ...observation(), providerId: 'market000' }, now, undefined, undefined, 500);
      const paused = rows.filter((_, i) => i % 2 === 0).map(row => row.alertSetId);
      const eligible = rows.filter((_, i) => i % 2 === 1).map(row => row.alertSetId);
      const registrations = storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_REGISTRATIONS);
      const setEnabled = (enabled: boolean) =>
        registrations.updateMany({ _id: { $in: paused } }, { $set: { priceAlertsEnabled: enabled } });
      await setEnabled(false);

      const ruleReads = sinon.spy(db, 'candidates');
      const registrationReads = sinon.spy(db, 'registrationsForRules');
      const { w, http, releaseAll } = holdPushes({ maxReservationsPerMarket: 1, maxOutstandingDeliveries: 48 });
      const recipients = () => http.getCalls().flatMap(call => call.args[0].body.external_user_ids).sort();
      releaseAll();
      expect(await w.poll()).to.equal('complete');
      expect(recipients()).to.deep.equal(eligible.map(id => 'profile-' + id).sort());
      expect((await Promise.all(ruleReads.returnValues)).flat().length).to.be.below(2000);
      expect((await Promise.all(registrationReads.returnValues)).flat().length).to.be.below(2000);

      // Resume without advancing the clock. Only the previously paused rules should fire.
      await setEnabled(true);
      http.resetHistory();
      expect(await w.poll()).to.equal('complete');
      expect(recipients()).to.deep.equal(paused.map(id => 'profile-' + id).sort());
    });

    it('grows registration lookups through paused rules and resets after a reservation', async () => {
      await seed([200]);
      await pauseRange(200, 0, 198);
      const candidates = sinon.spy(db, 'candidates');
      const registrations = sinon.spy(db, 'registrationsForRules');
      const { w, http, releaseAll } = holdPushes({ maxReservationsPerMarket: 100, maxOutstandingDeliveries: 1 });
      releaseAll();
      expect(await w.poll()).to.equal('complete');
      // The last 15 entries finish the first 100-rule buffer. The final candidate needs a fresh lookup.
      expect(registrations.getCalls().map(call => call.args[0].length)).to.deep.equal([1, 4, 16, 64, 15, 100, 1]);
      expect((await Promise.all(candidates.returnValues)).flat()).to.have.length(200);
      expect(http.callCount).to.equal(2);
    });

    it('bounds documents fetched when eligibility alternates and only one delivery slot is free', async () => {
      await seed([80]);
      const rows = await db.candidates({ ...observation(), providerId: 'market000' }, now, undefined, undefined, 80);
      for (const row of rows.filter((_, i) => i % 2 === 0)) {
        await db.saveRegistration(row.alertSetId, { pushEnabled: false });
      }
      const candidates = sinon.spy(db, 'candidates');
      const registrations = sinon.spy(db, 'registrationsForRules');
      const { w, http, releaseAll } = holdPushes({ maxOutstandingDeliveries: 1 });
      releaseAll();
      expect(await w.poll()).to.equal('complete');
      expect(candidates.callCount).to.equal(3);
      expect((await Promise.all(candidates.returnValues)).flat()).to.have.length(80);
      expect((await Promise.all(registrations.returnValues)).flat().length).to.be.at.most(200);
      expect(http.getCalls().map(call => call.args[0].body.external_user_ids[0]))
        .to.deep.equal(rows.filter((_, i) => i % 2 === 1).map(row => 'profile-' + row.alertSetId));
    });

    it('rechecks buffered rules atomically when a threshold changes or an alert is disabled', async () => {
      await seed([4]);
      const rows = await db.candidates({ ...observation(), providerId: 'market000' }, now, undefined, undefined, 4);
      const candidates = sinon.spy(db, 'candidates');
      const { w, http, afterClaim, releaseAll } = holdPushes({ maxOutstandingDeliveries: 1 });
      const full = afterClaim(1);
      const polling = w.poll();
      try {
        await full;
        expect(await candidates.firstCall.returnValue).to.have.length(4);
        await db.saveRule(rows[1].alertSetId, { ...asset, assetKey: 'market000', providerId: 'market000' }, 10, 'USD');
        await db.disableRule(rows[2].alertSetId, rows[2].assetKey);
      } finally {
        releaseAll();
        await polling;
      }
      expect(await polling).to.equal('complete');
      expect(http.getCalls().map(call => call.args[0].body.external_user_ids[0]))
        .to.deep.equal([rows[0], rows[3]].map(row => 'profile-' + row.alertSetId));
      expect(await w.poll()).to.equal('complete');
      expect(http.callCount).to.equal(3);
      expect(http.lastCall.args[0].body.external_user_ids).to.deep.equal(['profile-' + rows[1].alertSetId]);
      expect(http.lastCall.args[0].body.messages.android_push.extra.thresholdPct).to.equal(10);
    });

    it('bounds all markets to 25 outstanding recipients, 10 per turn and 4 concurrent requests', async () => {
      await seed([12, 12, 12]);
      const reserve = sinon.spy(db, 'reserve');
      const { w, http, claims, afterClaim, pending, releaseAll, flush } = holdPushes({
        maxReservationsPerMarket: 10, maxOutstandingDeliveries: 25, brazeConcurrency: 4
      });
      const full = afterClaim(25);
      const oneMore = afterClaim(26);
      const polling = w.poll();
      try {
        await full;
        expect(pending).to.have.length(4);
        expect(http.callCount).to.equal(4);
        expect(reserve.callCount).to.equal(25);
        expect(claims.callCount).to.equal(25);
        const ids = reserve.getCalls().map(call => call.args[0].providerId);
        expect(ids).to.deep.equal([...Array(10).fill('market000'), ...Array(10).fill('market001'), ...Array(5).fill('market002')]);
        expect(await storage.db.collection(PRICE_ALERT_COLLECTIONS.PRICE_ALERT_DELIVERIES).countDocuments({})).to.equal(25);
        expect(flush.called).to.equal(false);
        expect(await w.poll()).to.equal('idle');

        // Keep the oldest request blocked. A later completion must immediately free one slot.
        pending.pop()();
        await oneMore;
        expect(http.callCount).to.equal(5);
        expect(pending).to.have.length(4);
        expect(reserve.callCount).to.equal(26);
        expect(claims.callCount).to.equal(26);
      } finally {
        releaseAll();
        await polling;
      }
      expect(await polling).to.equal('complete');
      expect(flush.callCount).to.equal(1);
      expect(http.callCount).to.equal(36);
      expect(new Set(http.getCalls().map(call => call.args[0].body.external_user_ids[0])).size).to.equal(36);
      for (const call of http.getCalls()) {
        const { external_user_ids, messages } = call.args[0].body;
        expect(external_user_ids).to.have.length(1);
        const user = external_user_ids[0];
        expect(messages.android_push.alert).to.include(pairHash(user, deviceFor(Number(user.slice('profile-'.length)))));
        expect(messages.apple_push.alert.body).to.equal(messages.android_push.alert);
      }
    });

    it('drains all 47 acknowledged sends exactly once on a database error reserving number 48', async () => {
      await seed([49, 2]);
      const original = db.reserve.bind(db);
      const reserve = sinon.stub(db, 'reserve').callsFake(original);
      let failed: () => void;
      const failure = new Promise<void>(resolveFailure => { failed = resolveFailure; });
      reserve.onCall(47).callsFake(async () => {
        failed();
        throw new Error('reservation write failed');
      });
      const { w, http, claims, releaseAll, flush, track } = holdPushes();
      const polling = w.poll();
      try {
        await failure;
        expect(http.callCount).to.equal(4);
        expect(flush.called).to.equal(false);
        expect(await w.poll()).to.equal('idle');
      } finally {
        releaseAll();
        await polling;
      }
      expect(await polling).to.equal('error');
      expect(reserve.callCount).to.equal(48);
      expect(claims.callCount).to.equal(47);
      expect(http.getCalls().map(call => call.args[0].body.external_user_ids[0]))
        .to.deep.equal(claims.getCalls().map(call => call.args[0]));
      expect(track.callCount).to.equal(47);
      expect(flush.calledOnce && flush.calledAfter(track)).to.equal(true);
    });

    it('refreshes preferences and the target after waiting partway through a registration batch', async () => {
      await seed([5]);
      const rows = (await pauseRange(5, 0, 1)).slice(1);
      const registrations = sinon.spy(db, 'registrationsForRules');
      const { w, http, claims, afterClaim, releaseAll } = holdPushes({ maxOutstandingDeliveries: 1 });
      const full = afterClaim(1);
      const polling = w.poll();
      try {
        await full;
        expect(registrations.lastCall.args[0].map(row => row._id)).to.deep.equal(rows.map(row => row._id));
        await db.saveRegistration(rows[1].alertSetId, { pushEnabled: false });
        await db.saveRegistration(rows[2].alertSetId, { priceAlertsEnabled: false });
        await db.saveRegistration(rows[3].alertSetId, { externalUserId: 'changed-profile', brazeDeviceId: otherDevice });
      } finally {
        releaseAll();
        await polling;
      }
      expect(claims.callCount).to.equal(2);
      expect(http.callCount).to.equal(2);
      expect(http.lastCall.args[0].body.external_user_ids).to.deep.equal(['changed-profile']);
      expect(http.lastCall.args[0].body.messages.android_push.alert).to.include(pairHash('changed-profile', otherDevice));
      for (const row of rows.slice(1, 3)) {
        expect((await db.getRule(row.alertSetId, row.assetKey)).nextEligibleAt).to.equal(0);
      }
    });

    it('discards buffered candidates if the quote expires and resumes from the last processed rule', async () => {
      await seed([4]);
      const rows = await pauseRange(4, 0, 1);
      const candidates = sinon.spy(db, 'candidates');
      const { w, http, claims, afterClaim, releaseAll } = holdPushes({ maxOutstandingDeliveries: 1 });
      const full = afterClaim(1);
      const polling = w.poll();
      try {
        await full;
        clock.tick(options().maxSourceAgeMs + 1);
      } finally {
        releaseAll();
        await polling;
      }
      expect(claims.callCount).to.equal(1);
      expect(http.callCount).to.equal(1);
      expect(candidates.callCount).to.equal(1);
      expect(await candidates.firstCall.returnValue).to.have.length(4);
      candidates.resetHistory();
      expect(await w.poll()).to.equal('complete');
      expect(candidates.firstCall.args[2]).to.equal(rows[1]._id);
      expect(claims.callCount).to.equal(3);
      expect(new Set(http.getCalls().map(call => call.args[0].body.external_user_ids[0])).size).to.equal(3);
    });
  });

  it('uses one qualifying observation for more than two caps worth of rules', async () => {
    for (let i = 0; i < 7; i++) { await register('owner' + i); await rule('owner' + i); }
    prices.onFirstCall().resolves(market(10.2)); prices.onSecondCall().resolves(market(0));
    const w = worker(); w.pageSize = 3; w.maxReservationsPerMarket = 2;
    expect(await w.poll()).to.equal('complete');
    expect(sent.length).to.equal(7);
    expect(new Set(sent.map(item => item.rule._id)).size).to.equal(7);
    expect(new Set(sent.map(item => item.observation.id)).size).to.equal(1);
    expect(sent.every(item => item.observation.observedAt === now && item.observation.change24hPct === 10.2)).to.equal(true);
    expect(prices.callCount).to.equal(1);
    await w.poll(); expect(sent.length).to.equal(7);
  });

  it('competing workers taking continuation turns still send each reserved rule only once', async () => {
    for (let i = 0; i < 7; i++) { await register('owner' + i); await rule('owner' + i); }
    const workers = [worker(), worker(), worker()];
    for (const w of workers) { w.pageSize = 3; w.maxReservationsPerMarket = 2; }
    await Promise.all(workers.map(w => w.poll()));
    expect(sent.length).to.equal(7);
    expect(new Set(sent.map(item => item.rule._id)).size).to.equal(7);
    await workers[0].poll();
    expect(sent.length).to.equal(7);
    for (let i = 0; i < 7; i++) {
      expect((await db.getRule('owner' + i, asset.assetKey)).nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
    }
  });

  it('gives all provider batches their first round before any continuation', async () => {
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      for (let i = 0; i < (id === 'a' ? 3 : 1); i++) {
        await register(id + i); await rule(id + i, 'USD', 5, { ...asset, providerId: id });
      }
    }
    prices.callsFake(async ids => Object.fromEntries(ids.map(id => [id, market().bitcoin])));
    const w = new PriceAlertWorker(db, provider, delivery, priceAlertOptions({ ...options(), coinGeckoBatchSize: 1 }));
    w.pageSize = 2; w.maxReservationsPerMarket = 1;
    await w.poll();
    expect(sent.map(item => item.observation.providerId)).to.deep.equal(['a', 'b', 'c', 'd', 'e', 'a', 'a']);
    expect(prices.getCalls().map(call => call.args[0])).to.deep.equal([['a'], ['b'], ['c'], ['d'], ['e']]);
  });

  it('keeps separate observations for currencies sharing a provider market', async () => {
    for (const code of ['USD', 'EUR']) for (let i = 0; i < 3; i++) {
      await register(code + i); await rule(code + i, code);
    }
    prices.resolves({ bitcoin: { usd: 100, usd_24h_change: 6, eur: 90, eur_24h_change: -7, last_updated_at: now / 1000 } });
    const w = worker(); w.maxReservationsPerMarket = 1;
    await w.poll();
    expect(sent.map(item => item.rule.code)).to.deep.equal(['EUR', 'USD', 'EUR', 'USD', 'EUR', 'USD']);
    for (const code of ['USD', 'EUR']) {
      const items = sent.filter(item => item.rule.code === code);
      expect(new Set(items.map(item => item.observation.id)).size).to.equal(1);
      expect(items.every(item => item.observation.change24hPct === (code === 'USD' ? 6 : -7))).to.equal(true);
    }
    expect(new Set(sent.map(item => item.observation.id)).size).to.equal(2);
    expect(prices.callCount).to.equal(1);
  });

  it('rotates acquisition and first turns past a paused cohort that consumes freshness', async () => {
    for (let i = 0; i < 6; i++) { await register('paused' + i, { priceAlertsEnabled: false }); await rule('paused' + i); }
    const eth = { ...asset, assetKey: 'native:eth', coin: 'eth', providerId: 'ethereum' };
    await register('eth'); await rule('eth', 'USD', 5, eth);
    prices.callsFake(async () => ({ ...market(), ethereum: market().bitcoin }));
    const original = db.registrationsForRules.bind(db);
    sinon.stub(db, 'registrationsForRules').callsFake(async rules => {
      if (rules[0].providerId === 'bitcoin') clock.tick(100001);
      return original(rules);
    });
    const candidates = sinon.spy(db, 'candidates');
    const w = worker(); w.pageSize = 2; w.maxReservationsPerMarket = 1;
    await w.poll();
    expect(sent.length).to.equal(0);
    expect((await db.getRule('eth', eth.assetKey)).nextEligibleAt).to.equal(0);
    expect(candidates.getCalls().every(call => call.args[0].providerId === 'bitcoin')).to.equal(true);
    await w.poll();
    expect(sent.map(item => item.rule.alertSetId)).to.deep.equal(['eth']);
    expect(prices.firstCall.args[0]).to.deep.equal(['bitcoin', 'ethereum']);
    expect(prices.secondCall.args[0]).to.deep.equal(['ethereum', 'bitcoin']);
  });

  it('stops stale continuations and resumes at the saved position on a fresh poll', async () => {
    for (let i = 0; i < 5; i++) { await register('owner' + i); await rule('owner' + i); }
    const sorted = await db.candidates(observation(), now, undefined, undefined, 20);
    await register('eth'); await rule('eth', 'USD', 5, { ...asset, providerId: 'ethereum' });
    prices.callsFake(async () => ({ ...market(), ethereum: market().bitcoin }));
    delivery.send.callsFake(async items => {
      sent.push(...items);
      if (items.some(item => item.observation.providerId === 'ethereum')) clock.tick(300001);
    });
    const candidates = sinon.spy(db, 'candidates');
    const w = worker(); w.pageSize = 3; w.maxReservationsPerMarket = 2;
    await w.poll();
    expect(sent.map(item => item.rule._id).slice(0, 2)).to.deep.equal(sorted.slice(0, 2).map(item => item._id));
    expect(sent.length).to.equal(3);
    for (const item of sorted.slice(2)) expect((await db.getRule(item.alertSetId, asset.assetKey)).nextEligibleAt).to.equal(0);
    candidates.resetHistory();
    await w.poll();
    expect(sent.length).to.equal(6);
    expect(new Set(sent.map(item => item.rule._id)).size).to.equal(6);
    const resumed = candidates.getCalls().find(call => call.args[0].providerId === 'bitcoin');
    expect(resumed.args[2]).to.equal(sorted[1]._id);
    expect(resumed.args[0].observedAt).to.equal(now + 300001);
    expect(sent[3].observation.id).not.to.equal(sent[0].observation.id);
    expect(prices.callCount).to.equal(2);
  });

  it('handles a cap within a page, paused boundaries and wraparound without skipping or duplicating', async () => {
    for (let i = 0; i < 8; i++) { await register('owner' + i); await rule('owner' + i); }
    const sorted = await db.candidates(observation(), now, undefined, undefined, 20);
    for (const index of [1, 3, 6]) await db.saveRegistration(sorted[index].alertSetId, { priceAlertsEnabled: false });
    const w = worker(); w.pageSize = 4; w.maxReservationsPerMarket = 2;
    (w as any).positions.set('bitcoin:USD', sorted[6]._id);
    expect(await w.poll()).to.equal('complete');
    expect(sent.map(item => item.rule._id)).to.deep.equal([7, 0, 2, 4, 5].map(index => sorted[index]._id));
    for (const index of [1, 3, 6]) expect((await db.getRule(sorted[index].alertSetId, asset.assetKey)).nextEligibleAt).to.equal(0);
    expect(prices.callCount).to.equal(1);
  });

  describe('poll scheduling', () => {
    const useTimerClock = () => {
      clock.restore();
      clock = sinon.useFakeTimers({ now, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      return sinon.spy(global, 'setTimeout');
    };

    for (const [recoveryMs, expectedDelay] of [[2000, 60_000], [60_000, 60_000], [125_000, 121_000]]) {
      it(`preserves database backoff when a ${recoveryMs}ms Braze pause starts during drain`, async () => {
        for (const id of ['a', 'b', 'c']) { await register(id); await rule(id); }
        const timer = useTimerClock();
        const opts = priceAlertOptions({ pollIntervalMs: 60_000, brazeRecoveryDelayMs: recoveryMs, brazeBatchSize: 1 });
        const sender = new PriceAlertDelivery(opts, braze);
        const http = sinon.stub();
        http.onThirdCall().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
        http.onCall(3).callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
        sender.request = http as unknown as typeof sender.request;
        const original = db.reserve.bind(db);
        const reserve = sinon.stub(db, 'reserve').callsFake(original);
        const draining = new Promise<void>(ready => {
          reserve.onThirdCall().callsFake(async () => {
            setImmediate(ready);
            throw new Error('reservation failed');
          });
        });
        const w = new PriceAlertWorker(db, provider, sender, opts);
        const poll = sinon.spy(w, 'poll');
        try {
          w.start();
          await draining;
          expect(http.callCount).to.equal(2);
          http.firstCall.args[1](null, { statusCode: 429 });
          clock.tick(4000);
          http.secondCall.args[1](null, { statusCode: 201 }, { message: 'success' });
          expect(await poll.firstCall.returnValue).to.equal('error');
          expect(timer.lastCall.args[1]).to.equal(expectedDelay);
          clock.tick(expectedDelay - 1);
          expect(poll.callCount).to.equal(1);
          clock.tick(1);
          expect(await poll.secondCall.returnValue).to.equal('complete');
          expect(http.callCount).to.equal(4);
        } finally { w.stop(); }
      });
    }

    for (const [retry, delay] of [
      ['0', 60_000], [undefined, 1_800_000], ['invalid', 1_800_000], ['  ', 1_800_000], ['-1', 1_800_000]
    ] as const) {
      it(`uses the correct Braze retry delay for X-RateLimit-Retry-After ${JSON.stringify(retry)}`, async () => {
        await register(); await rule();
        const timer = useTimerClock();
        const opts = priceAlertOptions({ pollIntervalMs: 120_000 });
        const sender = new PriceAlertDelivery(opts, braze);
        const headers = {
          'x-ratelimit-reset': String(now / 1000 + 1800),
          ...(retry !== undefined && { 'x-ratelimit-retry-after': retry })
        };
        sender.request = sinon.stub().callsArgWith(1, null, { statusCode: 429, headers }) as unknown as typeof sender.request;
        const w = new PriceAlertWorker(db, provider, sender, opts);
        const poll = sinon.spy(w, 'poll');
        try {
          w.start();
          expect(await poll.firstCall.returnValue).to.equal('paused');
          expect(timer.lastCall.args[1]).to.equal(delay);
        } finally { w.stop(); }
      });
    }

    it('schedules a single recovery poll at the Braze retry deadline and then resumes normal cadence', async () => {
      await register(); await rule();
      await register('second'); await rule('second');
      const timer = useTimerClock();
      const opts = priceAlertOptions({ pollIntervalMs: 1000, brazeBatchSize: 1 });
      const sender = new PriceAlertDelivery(opts, braze);
      const http = sinon.stub();
      http.onFirstCall().callsFake((_req, cb) => cb(null, {
        statusCode: 429, headers: { 'x-ratelimit-retry-after': '125', 'x-ratelimit-reset': String(now / 1000 + 3600) }
      }));
      http.onSecondCall().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
      http.onThirdCall().callsArgWith(1, null, { statusCode: 201 }, { message: 'success' });
      sender.request = http as unknown as typeof sender.request;
      const w = new PriceAlertWorker(db, provider, sender, opts);
      const poll = sinon.spy(w, 'poll');
      try {
        w.start();
        expect(await poll.firstCall.returnValue).to.equal('paused');
        expect(timer.lastCall.args[1]).to.equal(125_000);
        clock.tick(124_999);
        expect(poll.callCount).to.equal(1);
        clock.tick(1);
        expect(await poll.secondCall.returnValue).to.equal('complete');
        expect(timer.lastCall.args[1]).to.equal(1000);
        expect(http.callCount).to.equal(3);
        expect(http.thirdCall.args[0].body.external_user_ids).to.deep.equal(http.firstCall.args[0].body.external_user_ids);
      } finally { w.stop(); }
    });

    for (const duration of [250, 1200]) {
      it(`waits only the remaining interval after a ${duration}ms poll and never overlaps`, async () => {
        await register(); await rule();
        const timer = useTimerClock();
        prices.callsFake(async () => { clock.tick(duration); return market(); });
        const w = new PriceAlertWorker(db, provider, delivery, priceAlertOptions({ ...options(), pollIntervalMs: 1000 }));
        const poll = sinon.spy(w, 'poll');
        try {
          w.start();
          expect(await poll.firstCall.returnValue).to.equal('complete');
          const delay = Math.max(0, 1000 - duration);
          expect(timer.lastCall.args[1]).to.equal(delay);
          expect(poll.callCount).to.equal(1);
          if (delay) { clock.tick(delay - 1); expect(poll.callCount).to.equal(1); clock.tick(1); }
          else clock.tick(0);
          expect(poll.callCount).to.equal(2);
          await poll.secondCall.returnValue;
          expect(sent.length).to.equal(1);
        } finally { w.stop(); }
      });
    }

    for (const failure of ['429', 'timeout', 'stale']) {
      it(`does not apply database backoff to ${failure} provider data`, async () => {
        await register(); await rule();
        const timer = useTimerClock();
        prices.callsFake(async () => {
          const original = market(); clock.tick(2000);
          if (failure === '429') throw { statusCode: 429 };
          if (failure === 'timeout') throw { code: 'ETIMEDOUT' };
          return original;
        });
        const w = new PriceAlertWorker(db, provider, delivery, priceAlertOptions({ ...options(), pollIntervalMs: 1000, maxSourceAgeMs: 100 }));
        const poll = sinon.spy(w, 'poll');
        try {
          w.start(); expect(await poll.firstCall.returnValue).to.equal('complete');
          expect(timer.lastCall.args[1]).to.equal(0);
          expect(sent.length).to.equal(0);
        } finally { w.stop(); }
      });
    }

    for (const switches of [{ enabled: true, workerEnabled: true }, { enabled: false, workerEnabled: true }, { enabled: true, workerEnabled: false }]) {
      it(`waits a full interval when idle with switches ${JSON.stringify(switches)}`, async () => {
        const timer = useTimerClock();
        const markets = sinon.stub(db, 'markets').callsFake(async () => { clock.tick(2000); return []; });
        const w = new PriceAlertWorker(db, provider, delivery, priceAlertOptions({ ...switches, pollIntervalMs: 1000 }));
        const poll = sinon.spy(w, 'poll');
        try {
          w.start(); expect(await poll.firstCall.returnValue).to.equal('idle');
          expect(timer.lastCall.args[1]).to.equal(1000);
          clock.tick(999); expect(poll.callCount).to.equal(1);
          clock.tick(1); expect(poll.callCount).to.equal(2);
          await poll.secondCall.returnValue;
          expect(markets.callCount).to.equal(switches.enabled && switches.workerEnabled ? 2 : 0);
          expect(prices.called).to.equal(false);
        } finally { w.stop(); }
      });
    }

    it('delivers a second asset on the next scheduled poll after an analytics flush throws', async () => {
      await register(); await rule();
      await rule(owner(), 'USD', 5, { ...asset, assetKey: 'native:eth', coin: 'eth', providerId: 'ethereum' });
      prices.onFirstCall().resolves({ ...market(), ethereum: market(1).bitcoin });
      prices.onSecondCall().resolves({ ethereum: market().bitcoin });
      useTimerClock();
      const analytics = new PriceAlertAnalytics();
      const flush = sinon.stub(analytics, 'flush');
      flush.onFirstCall().throws(new Error('flush unavailable'));
      const w = new PriceAlertWorker(db, provider, delivery, priceAlertOptions({ pollIntervalMs: 1000 }), analytics);
      const poll = sinon.spy(w, 'poll');
      try {
        w.start();
        expect(await poll.firstCall.returnValue).to.equal('complete');
        expect(sent.map(item => item.rule.providerId)).to.deep.equal(['bitcoin']);
        clock.tick(999);
        expect(poll.callCount).to.equal(1);
        clock.tick(1);
        expect(await poll.secondCall.returnValue).to.equal('complete');
        expect(sent.map(item => item.rule.providerId)).to.deep.equal(['bitcoin', 'ethereum']);
        expect(flush.calledTwice).to.equal(true);
      } finally { w.stop(); }
    });

    it('preserves database backoff when releasing a rejected batch fails during drain', async () => {
      await register(); await rule();
      const timer = useTimerClock();
      const opts = priceAlertOptions({ brazeRecoveryDelayMs: 2000 });
      const sender = new PriceAlertDelivery(opts, braze);
      sender.request = sinon.stub().callsArgWith(1, null, { statusCode: 429 }) as unknown as typeof sender.request;
      const release = sinon.stub(db, 'releaseReservations').rejects(new Error('release unavailable'));
      const w = new PriceAlertWorker(db, provider, sender, opts);
      const poll = sinon.spy(w, 'poll');
      try {
        w.start();
        expect(await poll.firstCall.returnValue).to.equal('error');
        expect(release.calledOnce).to.equal(true);
        expect(timer.lastCall.args[1]).to.equal(opts.pollIntervalMs);
        expect((await db.getRule(owner(), asset.assetKey)).nextEligibleAt).to.equal(now + PRICE_ALERT_COOLDOWN_MS);
      } finally { w.stop(); }
    });

    it('stops reservations and backs off after a suppression database failure even when analytics flushing throws', async () => {
      await register('paused', { priceAlertsEnabled: false }); await rule('paused');
      await register('eth'); await rule('eth', 'USD', 5, { ...asset, assetKey: 'native:eth', coin: 'eth', providerId: 'ethereum' });
      prices.callsFake(async () => ({ ...market(), ethereum: market().bitcoin }));
      const timer = useTimerClock();
      const reserve = sinon.spy(db, 'reserve');
      const mark = sinon.stub(db, 'markSuppressed').callsFake(async () => {
        clock.tick(500);
        throw new Error('suppression write failed');
      });
      const analytics = new PriceAlertAnalytics();
      sinon.stub(analytics, 'flush').throws(new Error('flush unavailable'));
      const w = new PriceAlertWorker(db, provider, delivery, options(), analytics);
      const poll = sinon.spy(w, 'poll');
      try {
        w.start();
        expect(await poll.firstCall.returnValue).to.equal('error');
        expect(mark.calledOnce).to.equal(true);
        expect(reserve.called).to.equal(false);
        expect(timer.lastCall.args[1]).to.equal(options().pollIntervalMs);
      } finally { w.stop(); }
    });

    it('waits a full interval after a market-discovery failure without reserving anything', async () => {
      await register(); await rule();
      const timer = useTimerClock();
      const markets = sinon.stub(db, 'markets');
      markets.onFirstCall().callsFake(async () => { clock.tick(1200); throw new Error('discovery failed'); });
      markets.onSecondCall().resolves([]);
      const reserve = sinon.spy(db, 'reserve');
      const w = new PriceAlertWorker(db, provider, delivery, priceAlertOptions({ ...options(), pollIntervalMs: 1000 }));
      const poll = sinon.spy(w, 'poll');
      try {
        w.start(); expect(await poll.firstCall.returnValue).to.equal('error');
        expect(timer.lastCall.args[1]).to.equal(1000);
        clock.tick(999); expect(poll.callCount).to.equal(1);
        clock.tick(1); await poll.secondCall.returnValue;
        expect(markets.callCount).to.equal(2);
        expect(reserve.called).to.equal(false); expect(sent.length).to.equal(0);
      } finally { w.stop(); }
    });

    it('stops all markets on a continuation error, sends acknowledged reservations and backs off', async () => {
      for (const id of ['bitcoin', 'zeta']) for (let i = 0; i < 4; i++) {
        await register(id + i); await rule(id + i, 'USD', 5, { ...asset, providerId: id });
      }
      const timer = useTimerClock();
      prices.callsFake(async () => ({ ...market(), zeta: market().bitcoin }));
      const original = db.reserve.bind(db);
      let count = 0;
      const reserve = sinon.stub(db, 'reserve').callsFake(async (...args) => {
        if (++count === 6) { clock.tick(1200); throw new Error('continuation write failed'); }
        return original(...args);
      });
      const w = new PriceAlertWorker(db, provider, delivery, priceAlertOptions({ ...options(), pollIntervalMs: 1000 }));
      w.pageSize = 3; w.maxReservationsPerMarket = 2;
      const poll = sinon.spy(w, 'poll');
      try {
        w.start(); expect(await poll.firstCall.returnValue).to.equal('error');
        expect(reserve.callCount).to.equal(6);
        expect(sent.map(item => item.observation.providerId)).to.deep.equal(['bitcoin', 'bitcoin', 'zeta', 'zeta', 'bitcoin']);
        expect(timer.lastCall.args[1]).to.equal(1000);
        clock.tick(999); expect(poll.callCount).to.equal(1);
        clock.tick(1); await poll.secondCall.returnValue;
        expect(sent.length).to.equal(8);
        expect(new Set(sent.map(item => item.rule._id)).size).to.equal(8);
      } finally { w.stop(); }
    });
  });
});

describe('Price alert primary reads and configuration', () => {
  it('rejects empty or invalid threshold lists', () => {
    for (const thresholds of [null, [], '5', 5, ['5'], [0], [10, -1], [NaN], [Infinity], [true]]) {
      expect(() => priceAlertOptions({ thresholds } as any)).to.throw('priceAlertsOpts.thresholds');
    }
  });

  it('explicitly requests primary reads for every registration/rule query', async () => {
    const cursor = { sort: sinon.stub().returnsThis(), limit: sinon.stub().returnsThis(), toArray: async () => [] };
    const collection = { findOne: sinon.stub().resolves(null), find: sinon.stub().returns(cursor),
      countDocuments: sinon.stub().resolves(0), aggregate: sinon.stub().returns(cursor) };
    const storage = new Storage({ db: { collection: () => collection } as any }).priceAlerts;
    await storage.getRegistration('owner'); await storage.getRule('owner', 'native:btc');
    await storage.listRules('owner'); await storage.countEnabledRules('owner');
    await storage.markets(); await storage.registrationsForRules([]);
    await storage.candidates({ providerId: 'bitcoin', code: 'USD', change24hPct: 10 } as any, now, undefined, undefined, 100);
    for (const method of Object.values(collection)) for (const call of method.getCalls()) {
      expect(call.args[1].readPreference).to.equal('primary');
    }
  });
  it('defaults both switches on and rejects unbounded/invalid numeric settings', () => {
    expect(priceAlertOptions()).to.include({ enabled: true, workerEnabled: true, coinGeckoBatchSize: 100, maxEnabledRules: 20,
      maxReservationsPerMarket: 48, maxCandidatesPerMarket: 100, maxOutstandingDeliveries: 200, brazeConcurrency: 4,
      brazeBatchSize: 50, brazeBatchWaitMs: 1000,
      brazeFailureThreshold: 5, brazeRecoveryDelayMs: 60_000 });
    for (const options of [{ coinGeckoBatchSize: 516 }, { maxEnabledRules: 0 }, { brazeConcurrency: NaN }, { pollIntervalMs: -1 },
      { brazeBatchSize: 0 }, { brazeBatchSize: 51 }, { brazeBatchSize: 2.5 }, { brazeBatchWaitMs: 0 },
      { brazeFailureThreshold: 0 }, { brazeFailureThreshold: 1.5 }, { brazeRecoveryDelayMs: 0 },
      { maxCandidatesPerMarket: 0 }, { maxCandidatesPerMarket: 1.5 }, { maxCandidatesPerMarket: Infinity },
      { maxReservationsPerMarket: 0 }, { maxReservationsPerMarket: 2.5 }, { maxOutstandingDeliveries: -1 },
      { maxOutstandingDeliveries: Infinity }, { enabled: 'true' }]) {
      expect(() => priceAlertOptions(options as any)).to.throw();
    }
    expect(priceAlertOptions({ coinGeckoBatchSize: 515 }).coinGeckoBatchSize).to.equal(515);
  });
  it('enforces the Node timer range only on options used as timer delays', () => {
    const max = 2_147_483_647;
    for (const key of ['pollIntervalMs', 'brazeTimeoutMs', 'brazeBatchWaitMs', 'brazeRecoveryDelayMs'] as const) {
      expect(priceAlertOptions({ [key]: max })[key]).to.equal(max);
      for (const delay of [max + 1, 30 * 24 * 3600 * 1000]) {
        expect(() => priceAlertOptions({ [key]: delay })).to.throw(key);
      }
    }
    expect(priceAlertOptions({ maxSourceAgeMs: max + 1 }).maxSourceAgeMs).to.equal(max + 1);
  });
});
