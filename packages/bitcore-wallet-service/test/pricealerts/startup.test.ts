import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { format } from 'util';
import { expect } from 'chai';
import { MongoClient, MongoError, MongoNetworkError, MongoParseError, MongoServerSelectionError, MongoWriteConcernError, ObjectID } from 'mongodb';
import sinon from 'sinon';
import { brazeAnalyticsTarget } from '../../src/lib/brazeConfig';
import logger from '../../src/lib/logger';
import {
  priceAlertOptions, validatePriceAlertBrazeSettings, validatePriceAlertCoinGeckoSettings
} from '../../src/lib/pricealerts/config';
import { PriceAlertStorage } from '../../src/lib/pricealerts/storage';
import { Storage } from '../../src/lib/storage';
import { connectPriceAlertStorage } from '../../src/pricealertsservice/connect';
import testConfig from '../test-config';

describe('Price alert daemon startup', function() {
  this.timeout(10000);
  it('replaces the entire default threshold list when the deployment provides a shorter one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bws-price-alert-config-'));
    try {
      const priceAlertsOpts = { thresholds: [10, 20] };
      writeFileSync(join(dir, 'bitcore.config.json'), JSON.stringify({ bitcoreWalletService: { priceAlertsOpts } }));
      const result = spawnSync(process.execPath, ['-e', `
        const config = require(${JSON.stringify(require.resolve('../../src/config'))}).default;
        const { priceAlertOptions } = require(${JSON.stringify(require.resolve('../../src/lib/pricealerts/config'))});
        const assert = require('node:assert/strict');
        assert.deepEqual(priceAlertOptions(config.priceAlertsOpts).thresholds, [10, 20]);
        assert.deepEqual(priceAlertOptions().thresholds, [5, 10, 15, 20]);
      `], { encoding: 'utf8', env: { ...process.env, BITCORE_CONFIG_PATH: dir, BWS_CONFIG_PATH: '/dev/null' } });
      expect(result.status, result.stderr).to.equal(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const valid = { pushServerUrlBraze: 'https://braze.invalid', authorizationKeyBraze: 'test-key-not-a-credential' };
  const invalid = [
    { label: 'missing URL', settings: { ...valid, pushServerUrlBraze: undefined }, field: 'pushServerUrlBraze' },
    { label: 'malformed URL', settings: { ...valid, pushServerUrlBraze: 'https://[bad' }, field: 'pushServerUrlBraze' },
    { label: 'relative URL', settings: { ...valid, pushServerUrlBraze: '/messages/send' }, field: 'pushServerUrlBraze' },
    { label: 'URL without authority', settings: { ...valid, pushServerUrlBraze: 'https:braze.invalid' }, field: 'pushServerUrlBraze' },
    { label: 'non-HTTP URL', settings: { ...valid, pushServerUrlBraze: 'file:///tmp/braze' }, field: 'pushServerUrlBraze' },
    { label: 'embedded newline in URL', settings: { ...valid, pushServerUrlBraze: 'https://bra\nze.invalid' }, field: 'pushServerUrlBraze' },
    { label: 'control byte in URL', settings: { ...valid, pushServerUrlBraze: 'https://braze.invalid/relay\0' }, field: 'pushServerUrlBraze' },
    { label: 'credentials in URL', settings: { ...valid, pushServerUrlBraze: 'https://user:fixture@braze.invalid' }, field: 'pushServerUrlBraze' },
    { label: 'query in URL', settings: { ...valid, pushServerUrlBraze: 'https://braze.invalid/?app=test' }, field: 'pushServerUrlBraze' },
    { label: 'fragment in URL', settings: { ...valid, pushServerUrlBraze: 'https://braze.invalid/#fragment' }, field: 'pushServerUrlBraze' },
    { label: 'missing key', settings: { ...valid, authorizationKeyBraze: undefined }, field: 'authorizationKeyBraze' },
    { label: 'non-string key', settings: { ...valid, authorizationKeyBraze: 12345 }, field: 'authorizationKeyBraze' },
    { label: 'empty key', settings: { ...valid, authorizationKeyBraze: '' }, field: 'authorizationKeyBraze' },
    { label: 'blank key', settings: { ...valid, authorizationKeyBraze: ' \t\n ' }, field: 'authorizationKeyBraze' },
    { label: 'trailing newline in key', settings: { ...valid, authorizationKeyBraze: valid.authorizationKeyBraze + '\n' }, field: 'authorizationKeyBraze' },
    { label: 'embedded CRLF in key', settings: { ...valid, authorizationKeyBraze: 'fixture\r\nsecond-line' }, field: 'authorizationKeyBraze' },
    { label: 'embedded control byte in key', settings: { ...valid, authorizationKeyBraze: 'fixture\0key' }, field: 'authorizationKeyBraze' },
    { label: 'non-ASCII key', settings: { ...valid, authorizationKeyBraze: 'fixture\u0100key' }, field: 'authorizationKeyBraze' },
    { label: 'placeholder key', settings: { ...valid, authorizationKeyBraze: 'You_have_to_put_something_here' }, field: 'authorizationKeyBraze' },
    { label: 'padded placeholder key', settings: { ...valid, authorizationKeyBraze: '  You_have_to_put_something_here  ' }, field: 'authorizationKeyBraze' }
  ];

  for (const { label, settings, field } of invalid) {
    it(`rejects ${label} without exposing the key`, () => {
      let failure: Error;
      try { validatePriceAlertBrazeSettings(settings); } catch (err) { failure = err; }
      expect(failure).to.be.instanceOf(Error);
      expect(failure.message).to.include('pushNotificationsOpts.' + field);
      const key = String(settings.authorizationKeyBraze ?? '').trim();
      if (key) expect(failure.message).not.to.include(key);
      expect(failure.message).not.to.include('You_have_to_put_something_here');
    });
  }

  it('accepts plausible HTTP and HTTPS settings without a network check', () => {
    expect(() => validatePriceAlertBrazeSettings(valid)).not.to.throw();
    expect(() => validatePriceAlertBrazeSettings({ ...valid, pushServerUrlBraze: 'http://localhost:7358' })).not.to.throw();
    expect(() => validatePriceAlertBrazeSettings()).to.throw('pushServerUrlBraze');
  });

  it('accepts public, Pro and local CoinGecko base URLs with optional path prefixes', () => {
    for (const settings of [
      { api: 'https://api.coingecko.com/api' },
      { api: 'https://pro-api.coingecko.com/api/', apiKey: 'test-pro-key' },
      { api: 'http://localhost:7358/relay/api' }
    ]) {
      expect(() => validatePriceAlertCoinGeckoSettings(settings)).not.to.throw();
    }
  });

  it('rejects invalid CoinGecko base URLs without exposing configuration values', () => {
    for (const api of [
      undefined, null, 123, '', '   ', '/api', 'https:example.com', 'https:///api', 'ftp://example.com/api',
      'https://[bad', 'https://example.com:65536/api', 'https://example.com/api ', 'https://ex\nample.com/api',
      'https://example.com\\api', 'https://user:private@example.com/api', 'https://example.com/api?key=private',
      'https://example.com/api#private'
    ]) {
      expect(() => validatePriceAlertCoinGeckoSettings({ api, apiKey: 'private-key' }))
        .to.throw('coinGecko.api').with.property('message').that.does.not.include('private');
    }
  });

  it('requires both shared tracking settings and rejects placeholder or malformed credentials', () => {
    expect(brazeAnalyticsTarget()).to.equal(undefined);
    for (const bwsTrackEventApiKey of [undefined, null, '', '  ', 'bad\nkey', 'You_have_to_put_something_here',
      'braze_bws_track_event_api_key_here', 1234]) {
      expect(brazeAnalyticsTarget({ bwsTrackEventApi: 'https://events.invalid', bwsTrackEventApiKey })).to.equal(undefined);
    }
    for (const { settings, field } of invalid) {
      if (field !== 'pushServerUrlBraze') continue;
      expect(brazeAnalyticsTarget({ bwsTrackEventApi: settings.pushServerUrlBraze, bwsTrackEventApiKey: 'track' }))
        .to.equal(undefined);
    }
  });

  it('keeps tracking and push URLs, path prefixes and credentials separate', () => {
    const push = validatePriceAlertBrazeSettings({ ...valid, pushServerUrlBraze: ' https://braze.invalid/relay/v1///\n' });
    const analytics = brazeAnalyticsTarget({ bwsTrackEventApi: 'https://events.invalid/api///', bwsTrackEventApiKey: 'track' });
    expect(push).to.deep.equal({
      messagesSendUrl: 'https://braze.invalid/relay/v1/messages/send',
      authorization: 'Bearer ' + valid.authorizationKeyBraze
    });
    expect(analytics).to.deep.equal({
      usersTrackUrl: 'https://events.invalid/api/users/track', authorization: 'Bearer track'
    });
  });

  it('accepts either untracked sending or a complete two-platform campaign', () => {
    expect(() => validatePriceAlertBrazeSettings(valid, priceAlertOptions())).not.to.throw();
    const reporting = { campaignId: 'campaign', appleMessageVariationId: 'apple', androidMessageVariationId: 'android' };
    expect(() => validatePriceAlertBrazeSettings(valid, priceAlertOptions(reporting))).not.to.throw();
    for (const field of Object.keys(reporting)) {
      for (const value of ['', '   ', 'x'.repeat(257), 123]) {
        const incomplete = priceAlertOptions({ ...reporting, [field]: value });
        expect(() => validatePriceAlertBrazeSettings(valid, incomplete)).to.throw('priceAlertsOpts.' + field);
      }
    }
  });

  // Invalid-config cases must fail before making any connection or poll.
  const workerModules = `
    const { Storage } = require(${JSON.stringify(require.resolve('../../src/lib/storage'))});
    const { PriceAlertWorker } = require(${JSON.stringify(require.resolve('../../src/lib/pricealerts/worker'))});
  `;
  const noConnect = 'Storage.prototype.connect = () => { throw new Error("Unexpected storage connection"); };';
  const noPoll = 'PriceAlertWorker.prototype.poll = () => { throw new Error("Unexpected poll"); };';
  const daemon = (settings, switches, setup = workerModules + noConnect + noPoll) => spawnSync(process.execPath, ['-e', `
    const config = require(${JSON.stringify(require.resolve('../../src/config'))}).default;
    Object.assign(config, ${JSON.stringify({ priceAlertsOpts: switches, pushNotificationsOpts: settings, storageOpts: testConfig })});
    config.coinGecko = { api: 'https://coingecko.invalid/api' };
    ${setup}
    require(${JSON.stringify(require.resolve('../../src/pricealertsservice/pricealertsservice'))});
  `], { encoding: 'utf8', timeout: 5000, env: { ...process.env, BITCORE_CONFIG_PATH: '/dev/null', BWS_CONFIG_PATH: '/dev/null' } });

  for (const [label, field, value] of [
    ['relative URL', 'pushServerUrlBraze', '/relative'],
    ['newline inside the URL', 'pushServerUrlBraze', 'https://braze.invalid/gate\nway'],
    ['placeholder key', 'authorizationKeyBraze', 'You_have_to_put_something_here'],
    ['trailing newline', 'authorizationKeyBraze', valid.authorizationKeyBraze + '\n']
  ]) {
    it(`exits before connecting or polling with a ${label}`, () => {
      const settings = { ...valid, [field]: value };
      const result = daemon(settings, { enabled: true, workerEnabled: true });
      expect(result.error).to.equal(undefined);
      expect(result.status).to.equal(1);
      const output = result.stdout + result.stderr;
      expect(output).to.include('Price alert service cannot start');
      expect(output).to.include('pushNotificationsOpts.' + field);
      expect(output).not.to.include(settings.authorizationKeyBraze.trim());
      expect(output).not.to.include('Unexpected');
    });
  }
  for (const [label, coinGecko] of [
    ['missing configuration', undefined],
    ['missing URL', { apiKey: 'private-key' }],
    ['malformed URL', { api: 'https://[private-host/api', apiKey: 'private-key' }]
  ]) {
    it(`exits before connecting or polling when CoinGecko has a ${label}`, () => {
      const result = daemon(valid, undefined, `
        config.coinGecko = ${JSON.stringify(coinGecko)};
        ${workerModules}
        ${noConnect}
        ${noPoll}
      `);
      const output = result.stdout + result.stderr;
      expect(result.error).to.equal(undefined);
      expect(result.status, output).to.equal(1);
      expect(output).to.include('Price alert service cannot start').and.include('coinGecko.api');
      expect(output).not.to.match(/private-host|private-key|Unexpected/);
      expect(output).not.to.include(valid.authorizationKeyBraze);
    });
  }
  it('rejects a campaign without variations before connecting or polling', () => {
    const result = daemon(valid, { enabled: true, workerEnabled: true, campaignId: 'campaign' });
    expect(result.error).to.equal(undefined);
    expect(result.status).to.equal(1);
    const output = result.stdout + result.stderr;
    expect(output).to.include('priceAlertsOpts.appleMessageVariationId');
    expect(output).not.to.include(valid.authorizationKeyBraze);
    expect(output).not.to.include('Unexpected');
  });
  for (const switches of [{ enabled: false, workerEnabled: false }, { enabled: false }, { workerEnabled: false }]) {
    it(`keeps a live idle PID without loading worker dependencies when switches are ${JSON.stringify(switches)}`, () => {
      const heavyModules = ['../../src/lib/storage', '../../src/externalservices/coingecko', '../../src/lib/pricealerts/delivery',
        '../../src/lib/pricealerts/worker', '@bitpay-labs/crypto-wallet-core', 'mongodb', 'request'].map(id => require.resolve(id));
      const result = daemon({}, { ...switches, campaignId: 'campaign', pollIntervalMs: 25 }, `
        delete config.coinGecko;
        const checks = require(${JSON.stringify(require.resolve('../../src/lib/pricealerts/config'))});
        checks.validatePriceAlertBrazeSettings = () => { throw new Error('Unexpected validation'); };
        checks.validatePriceAlertCoinGeckoSettings = () => { throw new Error('Unexpected validation'); };
        // This probe cannot keep the child alive by itself.
        setTimeout(() => {
          const loaded = ${JSON.stringify(heavyModules)}.filter(id => require.cache[id]);
          if (loaded.length) throw new Error('Unexpected modules: ' + loaded.join(', '));
          console.log('Idle PID is alive');
          process.exit(0);
        }, 100).unref();
      `);
      expect(result.error).to.equal(undefined);
      expect(result.status).to.equal(0);
      expect(result.stdout + result.stderr).to.include('Price alert worker disabled; staying idle');
      expect(result.stdout + result.stderr).to.include('Idle PID is alive');
      expect(result.stdout + result.stderr).not.to.include('Unexpected');
    });
  }
  function verifyDiscovery(setup: string, expectedAttempts = 2, checkWorker = ''): string {
    const result = daemon(valid, undefined, `
      ${workerModules}
      ${setup}
      const connect = Storage.prototype.connect;
      let attempts = 0, storage;
      Storage.prototype.connect = function(opts, done, initialize) {
        attempts++;
        storage = this;
        return connect.call(this, opts, done, initialize);
      };
      PriceAlertWorker.prototype.poll = async function() {
        this.stop();
        ${checkWorker}
        await this.storage.markets();
        console.log('Read markets from', storage.db.databaseName, 'on attempt', attempts);
        await new Promise((resolve, reject) => storage.disconnect(err => err ? reject(err) : resolve()));
        return 'idle';
      };
    `);
    const output = result.stdout + result.stderr;
    expect(result.error).to.equal(undefined);
    expect(result.status, output).to.equal(0);
    expect(output).to.include('Read markets from bws_test on attempt ' + expectedAttempts);
    return output;
  }

  it('starts polling without a CoinGecko key or a priceAlertsOpts override', () => {
    verifyDiscovery('', 1);
  });

  it('routes price alert events through the shared Braze tracking settings at startup', () => {
    const output = verifyDiscovery(`
      config.braze = { bwsTrackEventApi: 'https://events.invalid/relay/', bwsTrackEventApiKey: 'tracking-key' };
    `, 1, `
      require(${JSON.stringify(require.resolve('../../src/lib/braze'))}).brazeService.request = (req, done) => {
        if (req.url === 'https://events.invalid/relay/users/track' && req.headers.Authorization === 'Bearer tracking-key') {
          console.log('Used shared Braze tracking settings');
        }
        done(null, { statusCode: 201 }, { message: 'success', events_processed: 1 });
      };
      this.analytics.track({ rule: { coin: 'btc', thresholdPct: 5 }, observation: { change24hPct: 6 }, externalUserId: 'test' }, Date.now());
      this.analytics.flush();
    `);
    expect(output).to.include('Used shared Braze tracking settings');
    expect(output).not.to.include('tracking-key');
  });

  it('keeps polling without exposing invalid shared Braze tracking settings', () => {
    const output = verifyDiscovery(`
      config.braze = { bwsTrackEventApi: 'https://events.invalid/?token=private-value', bwsTrackEventApiKey: 'tracking-key' };
    `, 1);
    expect(output).to.include('Price alert events will only be logged locally');
    expect(output).not.to.match(/private-value|tracking-key/);
  });

  it('starts polling with a CoinGecko Pro URL and key', () => {
    const pro = { api: 'https://pro.coingecko.invalid/api/', apiKey: 'test-pro-key' };
    verifyDiscovery(`config.coinGecko = ${JSON.stringify(pro)};`, 1);
  });

  it('starts with a conflicting wallet index and reports a conflicting alert index before polling', async () => {
    const client = await MongoClient.connect(testConfig.mongoDb.uri, { useUnifiedTopology: true });
    const db = client.db(testConfig.mongoDb.dbname);
    const suffix = new ObjectID().toHexString();
    const wallets = await db.createCollection('startup_wallets_' + suffix);
    const rules = await db.createCollection('startup_rules_' + suffix);
    // Give this worker private collections in bws_test so the two conflicts cannot
    // change the indexes used by other services or tests.
    const useFixtures = `
      const { Db } = require(${JSON.stringify(require.resolve('mongodb'))});
      const collection = Db.prototype.collection;
      Db.prototype.collection = function(name, ...args) {
        if (name === 'wallets') { console.log('Unexpected wallet index build'); name = ${JSON.stringify(wallets.collectionName)}; }
        if (name === 'price_alert_rules') name = ${JSON.stringify(rules.collectionName)};
        return collection.call(this, name, ...args);
      };
    `;
    try {
      await wallets.createIndex({ id: 1 }, { sparse: true });
      const output = verifyDiscovery(useFixtures, 1);
      expect(output).not.to.include('Unexpected wallet index build');
      const keys = (await rules.indexes()).map(index => index.key);
      expect(keys).to.deep.include({ alertSetId: 1, enabled: 1 });
      expect(keys).to.deep.include({ enabled: 1, nextEligibleAt: 1, thresholdPct: 1, providerId: 1, code: 1 });
      expect(keys).to.deep.include({ enabled: 1, providerId: 1, code: 1, _id: 1, thresholdPct: 1, nextEligibleAt: 1 });

      await rules.dropIndex('alertSetId_1_enabled_1');
      await rules.createIndex({ alertSetId: 1, enabled: 1 }, { sparse: true });
      const failed = daemon(valid, { enabled: true, workerEnabled: true }, workerModules + useFixtures + noPoll);
      const failure = failed.stdout + failed.stderr;
      expect(failed.error).to.equal(undefined);
      expect(failed.status, failure).to.equal(1);
      expect(failure).to.include('Connected to MongoDB database bws_test');
      expect(failure).to.match(/Price alert service cannot start: .*index initialization failed \(code (85|86)\)/);
      expect(failure).not.to.include('Price alert service started');
      expect(failure).not.to.include('Unexpected');
    } finally {
      try { await Promise.all([wallets.drop(), rules.drop()]); }
      finally { await client.close(); }
    }
  });

  it('reaches market discovery in the same process after a transient startup outage', () => {
    verifyDiscovery(`
      const { MongoClient, MongoServerSelectionError } = require(${JSON.stringify(require.resolve('mongodb'))});
      const original = MongoClient.connect;
      MongoClient.connect = function(uri, opts, done) {
        MongoClient.connect = original;
        done(new MongoServerSelectionError('temporary outage'));
      };
    `);
  });

  it('retries an index acknowledgement timeout with the configured write concern before polling', () => {
    const output = verifyDiscovery(`
      const { MongoClient, MongoWriteConcernError } = require(${JSON.stringify(require.resolve('mongodb'))});
      const { PriceAlertStorage } = require(${JSON.stringify(require.resolve('../../src/lib/pricealerts/storage'))});
      config.storageOpts.mongoDb.uri += '?w=majority&wtimeoutMS=1000';
      let build = 0;
      const dial = MongoClient.connect;
      MongoClient.connect = function(uri, opts, done) {
        return dial.call(this, uri, { ...opts, monitorCommands: true }, (err, client) => {
          client?.on('commandStarted', ({ command }) => {
            if (command.createIndexes === 'price_alert_rules') {
              console.log('Index write concern', build, command.writeConcern?.w, command.writeConcern?.wtimeout);
            }
          });
          done(err, client);
        });
      };
      const createIndexes = PriceAlertStorage.createIndexes;
      PriceAlertStorage.createIndexes = async db => {
        build++;
        await createIndexes(db);
        if (build === 1) {
          // The primary can have the indexes before replication acknowledges them.
          const detail = { code: 64, errmsg: 'waiting for replication timed out', errInfo: { wtimeout: true } };
          throw new MongoWriteConcernError(detail, { ok: 1, writeConcernError: detail });
        }
      };
    `);
    expect(output).to.include('(index write concern timeout). Retrying in 1000 ms');
    const concerns = output.split('\n').filter(line => line.startsWith('Index write concern'));
    expect([...new Set(concerns)]).to.deep.equal(['Index write concern 1 majority 1000', 'Index write concern 2 majority 1000']);
  });

  for (const [lookup, code] of [['resolveSrv', 'ETIMEOUT'], ['resolveTxt', 'ESERVFAIL'], ['resolveTxt', 'EREFUSED']]) {
    it(`retries ${lookup} ${code} with the SRV URI and reaches market discovery`, () => {
      const output = verifyDiscovery(`
        const dns = require('node:dns');
        const target = new URL(config.storageOpts.mongoDb.uri);
        config.storageOpts.mongoDb.uri = 'mongodb+srv://seed.pricealerts.test/bws_test?ssl=false';
        const member = 'node.pricealerts.test';
        const lookupHost = dns.lookup;
        dns.lookup = (host, ...args) => lookupHost(host === member ? target.hostname.replace(/^\\[|\\]$/g, '') : host, ...args);
        dns.resolveSrv = (_name, done) => process.nextTick(done, null,
          [{ name: member, port: Number(target.port || 27017), priority: 0, weight: 0 }]);
        dns.resolveTxt = (_name, done) => process.nextTick(done, Object.assign(new Error('no optional TXT record'), { code: 'ENODATA' }));
        const method = ${JSON.stringify(lookup)};
        const recoveredLookup = dns[method];
        dns[method] = (_name, done) => {
          dns[method] = recoveredLookup;
          process.nextTick(done, Object.assign(new Error('temporary DNS failure'), { code: ${JSON.stringify(code)} }));
        };
      `);
      expect(output).to.include(`(${code}). Retrying in 1000 ms`);
      expect(output).not.to.include('Check the credentials');
    });
  }
});

describe('Price alert MongoDB startup', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('logs only the database name on connection and preserves normal wallet index initialization', () => {
    const db = { databaseName: 'bws_test' };
    const client = { db: sandbox.stub().returns(db) };
    const connect = sandbox.stub(MongoClient, 'connect').callsArgWith(2, null, client);
    const indexes = sandbox.stub(Storage, 'createIndexes');
    const info = sandbox.stub(logger, 'info');
    const uri = 'mongodb://fixture-user:fixture-password@fixture.internal:27017/bws_test?replicaSet=fixture-set';
    const storage = new Storage();
    const ready = sandbox.spy();
    storage.connect({ mongoDb: { uri, dbname: 'bws_test' } }, ready);
    expect(ready.calledOnce).to.equal(true);
    expect(connect.firstCall.args[0]).to.equal(uri);
    expect(indexes.calledOnceWithExactly(db)).to.equal(true);
    const output = info.getCalls().map(call => format(...call.args)).join('\n');
    expect(output).to.include('bws_test');
    expect(output).not.to.include('fixture');
    expect(output).not.to.include('mongodb://');
  });

  it('waits for each failed connection, backs off to one minute, and starts once on recovery', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    sandbox.stub(logger, 'warn');
    const storage = new Storage();
    const connect = sandbox.stub(storage, 'connect');
    const indexes = sandbox.stub(PriceAlertStorage, 'createIndexes').resolves();
    const ready = sandbox.spy();
    const networkError = new MongoNetworkError('connection refused');
    const selectionError = Object.assign(new MongoServerSelectionError('no primary'), { reason: { error: networkError } });
    connectPriceAlertStorage(storage, testConfig.mongoDb, ready);
    const delays = [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000];
    for (const [i, delay] of delays.entries()) {
      expect(connect.callCount).to.equal(i + 1);
      expect(connect.lastCall.args[0]).to.deep.equal({ mongoDb: testConfig.mongoDb });
      expect(connect.lastCall.args[2]).to.equal(indexes);
      // A slow, still-pending connection must not start another attempt.
      clock.tick(120000);
      expect(connect.callCount).to.equal(i + 1);
      connect.lastCall.args[1](i % 2 ? selectionError : networkError);
      clock.tick(delay - 1);
      expect(connect.callCount).to.equal(i + 1);
      clock.tick(1);
    }
    expect(ready.called).to.equal(false);
    expect(indexes.called).to.equal(false);
    expect(connect.callCount).to.equal(delays.length + 1);
    connect.lastCall.args[1]();
    await Promise.resolve();
    clock.tick(120000);
    expect(connect.callCount).to.equal(delays.length + 1);
    expect(ready.calledOnce).to.equal(true);
    expect(ready.firstCall.args[0]).to.equal(undefined);
  });

  it('retries a transient index failure and waits for the successful build', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    sandbox.stub(logger, 'warn');
    const storage = new Storage();
    const client = { db: () => ({ databaseName: 'bws_test' }) };
    const dial = sandbox.stub(MongoClient, 'connect').callsArgWith(2, null, client);
    const indexes = sandbox.stub(PriceAlertStorage, 'createIndexes');
    indexes.onFirstCall().rejects(new MongoNetworkError('temporary failure while building indexes'));
    let finish: () => void;
    indexes.onSecondCall().returns(new Promise<void>(resolve => { finish = resolve; }));
    const ready = sandbox.spy();
    connectPriceAlertStorage(storage, testConfig.mongoDb, ready);
    await Promise.resolve();
    clock.tick(999);
    expect(indexes.callCount).to.equal(1);
    clock.tick(1);
    clock.tick(120000);
    expect(dial.calledOnce).to.equal(true);
    expect(indexes.callCount).to.equal(2);
    expect(ready.called).to.equal(false);
    finish();
    await Promise.resolve();
    expect(ready.calledOnce).to.equal(true);
  });

  it('reports permanent connection errors immediately, including wrapped authentication failures', () => {
    const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const auth = new MongoError({ code: 18, message: 'authentication failed' });
    for (const error of [new MongoParseError('invalid URI'), Object.assign(new Error('invalid DNS name'), { code: 'EBADNAME' }), auth,
      Object.assign(new MongoServerSelectionError('selection failed'), { reason: { error: auth } })]) {
      const storage = new Storage();
      const connect = sandbox.stub(storage, 'connect').callsArgWith(1, error);
      const ready = sandbox.spy();
      connectPriceAlertStorage(storage, testConfig.mongoDb, ready);
      expect(ready.calledOnceWithExactly(error)).to.equal(true);
      clock.tick(120000);
      expect(connect.callCount).to.equal(1);
    }
  });

  it('keeps unconfirmed code 64 timeouts and conflicting index options fatal', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const storage = new Storage({ db: {} as any });
    const indexes = sandbox.stub(PriceAlertStorage, 'createIndexes');
    const details = [
      { code: 64 },
      { code: 64, errInfo: { wtimeout: false } },
      { code: 64, errInfo: { wtimeout: 'true' } },
      { code: 85, errInfo: { wtimeout: true } }
    ];
    for (const detail of details) {
      const failure = new MongoWriteConcernError(detail);
      indexes.rejects(failure);
      const ready = sandbox.spy();
      connectPriceAlertStorage(storage, testConfig.mongoDb, ready);
      await Promise.resolve();
      expect(ready.calledOnceWithExactly(failure)).to.equal(true);
    }
    clock.tick(60000);
    expect(indexes.callCount).to.equal(details.length);
  });

  for (const message of ['self-signed certificate', 'unable to verify the first certificate',
    'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'authentication failed',
    'SSL routines:ssl3_read_bytes:tlsv1 alert protocol version', 'SSL routines:tls_early_post_process_client_hello:unsupported protocol',
    'SSL routines:ssl3_get_record:wrong version number']) {
    it(`stops immediately on a wrapped ${message}`, () => {
      const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const warn = sandbox.stub(logger, 'warn');
      const storage = new Storage();
      const error = new MongoNetworkError(new Error(message));
      const failure = Object.assign(new MongoServerSelectionError('selection failed'), { reason: { error } });
      const connect = sandbox.stub(storage, 'connect').callsArgWith(1, failure);
      const ready = sandbox.spy();
      connectPriceAlertStorage(storage, testConfig.mongoDb, ready);
      clock.tick(120000);
      expect(ready.calledOnceWithExactly(failure)).to.equal(true);
      expect(connect.calledOnce).to.equal(true);
      expect(warn.called).to.equal(false);
    });
  }

  it('retries a wrapped transport error without logging connection details', () => {
    const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const warn = sandbox.stub(logger, 'warn');
    const storage = new Storage();
    const connect = sandbox.stub(storage, 'connect');
    const error = new MongoNetworkError('unexpected transport failure mongodb+srv://operator:private-password@private.example/bws_test');
    const failure = Object.assign(new MongoServerSelectionError('selection failed'), { reason: { error } });
    connect.onFirstCall().callsArgWith(1, failure);
    connect.onSecondCall().callsArg(1);
    const ready = sandbox.spy();
    connectPriceAlertStorage(storage, testConfig.mongoDb, ready);
    expect(warn.calledOnce).to.equal(true);
    const log = format(...warn.firstCall.args);
    expect(log).to.include('MongoDB network error').and.to.include('Retrying in 1000 ms');
    expect(log).not.to.match(/private|mongodb:|\n/);
    expect(ready.called).to.equal(false);
    clock.tick(1000);
    expect(ready.calledOnce).to.equal(true);
  });
});
