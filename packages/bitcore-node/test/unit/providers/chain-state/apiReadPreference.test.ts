import { expect } from 'chai';
import { ReadPreference } from 'mongodb';
import * as sinon from 'sinon';
import { BitcoinBlockStorage } from '../../../../src/models/block';
import { CoinStorage } from '../../../../src/models/coin';
import { TransactionStorage } from '../../../../src/models/transaction';
import { InternalStateProvider } from '../../../../src/providers/chain-state/internal/internal';
import { Config } from '../../../../src/services/config';
import { Storage } from '../../../../src/services/storage';
import { unitAfterHelper, unitBeforeHelper } from '../../../helpers/unit';

const chain = 'BTC';
const network = 'regtest';
const txid = 'a'.repeat(64);
const address = 'mpRBqHHz3EGRJ3Cv7vKv3k6EmUsuV3U7vy';

/** A stand-in for a driver cursor: every chained call returns itself, toArray resolves `docs`. */
function fakeCursor(docs: any[] = []) {
  const cursor: any = {};
  for (const method of ['addCursorFlag', 'sort', 'project', 'limit', 'stream']) {
    cursor[method] = sinon.stub().returns(cursor);
  }
  cursor.toArray = sinon.stub().resolves(docs);
  cursor.hasNext = sinon.stub().resolves(docs.length > 0);
  cursor.close = sinon.stub().resolves();
  return cursor;
}

/** Each model's `collection` is a getter that builds a new Collection, so pin one fake per model. */
function pinCollections(sandbox: sinon.SinonSandbox) {
  const tx = { findOne: sinon.stub().resolves({ txid, blockHeight: 100 }) };
  const coins = {
    find: sinon.stub().callsFake(() => fakeCursor()),
    aggregate: sinon.stub().callsFake(() => fakeCursor())
  };
  const blocks = { findOne: sinon.stub().resolves({ height: 110 }) };
  sandbox.stub(TransactionStorage, 'collection').get(() => tx);
  sandbox.stub(CoinStorage, 'collection').get(() => coins);
  sandbox.stub(BitcoinBlockStorage, 'collection').get(() => blocks);
  return { tx, coins, blocks };
}

describe('InternalStateProvider: read preference of API lookups (default config)', function() {
  before(unitBeforeHelper);
  after(unitAfterHelper);

  const sandbox = sinon.createSandbox();
  let provider: InternalStateProvider;
  let collections: ReturnType<typeof pinCollections>;

  beforeEach(function() {
    provider = new InternalStateProvider(chain);
    collections = pinCollections(sandbox);
  });

  afterEach(function() {
    sandbox.restore();
  });

  it('getCoinsForTx reads the tx and its inputs and outputs with the connection default', async function() {
    await provider.getCoinsForTx({ chain, network, txid });

    expect(collections.tx.findOne.callCount).to.equal(1);
    expect(collections.tx.findOne.firstCall.args[0]).to.deep.equal({ chain, network, txid });
    expect((collections.tx.findOne.firstCall.args[1] || {}).readPreference).to.equal(undefined);

    expect(collections.coins.find.callCount).to.equal(2);
    expect(collections.coins.find.firstCall.args[0]).to.deep.equal({ chain, network, spentTxid: txid });
    expect(collections.coins.find.secondCall.args[0]).to.deep.equal({ chain, network, mintTxid: txid });
    for (const call of collections.coins.find.getCalls()) {
      expect((call.args[1] || {}).readPreference).to.equal(undefined);
    }
  });

  for (const [label, other] of [['chain', { chain: 'BCH', network }], ['network', { chain, network: 'testnet' }]] as const) {
    it(`getCoinsForTx does not take a record of the txid on another ${label} for the requested one`, async function() {
      const records = [{ txid, ...other, blockHeight: 100 }];
      collections.tx.findOne.callsFake(async (query: any) =>
        records.find(record => Object.entries(query).every(([key, value]) => record[key] === value)) || null
      );

      let error: Error | undefined;
      await provider.getCoinsForTx({ chain, network, txid }).catch(err => (error = err));

      expect(error && error.message).to.equal(`No such transaction ${txid}`);
      expect(collections.coins.find.callCount).to.equal(0);
    });
  }

  it('getCoinsForTx throws after one read when the tx is missing', async function() {
    collections.tx.findOne.resolves(null);

    let error: Error | undefined;
    await provider.getCoinsForTx({ chain, network, txid }).catch(err => (error = err));

    expect(error && error.message).to.equal(`No such transaction ${txid}`);
    expect(collections.tx.findOne.callCount).to.equal(1);
    expect(collections.coins.find.callCount).to.equal(0);
  });

  it('getLocalTip reads from the connection default', async function() {
    await provider.getLocalTip({ chain, network });

    expect(collections.blocks.findOne.callCount).to.equal(1);
    expect(collections.blocks.findOne.firstCall.args).to.deep.equal([
      { chain, network, processed: true },
      { sort: { height: -1 } }
    ]);
  });

  it('getBalanceForAddress aggregates with the connection default', async function() {
    const balance = await provider.getBalanceForAddress({ chain, network, address, args: {} } as any);

    expect(balance).to.deep.equal({ confirmed: 0, unconfirmed: 0, balance: 0 });
    expect(collections.coins.aggregate.callCount).to.equal(1);
    const [pipeline, options] = collections.coins.aggregate.firstCall.args;
    expect(pipeline[0]).to.deep.equal({
      $match: { chain, network, address, spentHeight: { $lt: 0 }, mintHeight: { $gt: -3 } }
    });
    expect(options).to.deep.equal({});
  });

  it('streamAddressTransactions finds with the connection default', async function() {
    await provider.streamAddressTransactions({ chain, network, address, args: { limit: 10 } } as any);

    expect(collections.coins.find.callCount).to.equal(1);
    expect(collections.coins.find.firstCall.args).to.deep.equal([
      { chain, network, address },
      { sort: { _id: -1 }, limit: 10 }
    ]);
  });
});

describe('InternalStateProvider: read preference of API lookups (services.api.readPreference set)', function() {
  before(unitBeforeHelper);
  after(unitAfterHelper);

  const sandbox = sinon.createSandbox();
  let provider: InternalStateProvider;
  let collections: ReturnType<typeof pinCollections>;

  function configure(settings: { readPreference?: string; maxStalenessSeconds?: number }) {
    const api = Config.for('api');
    sandbox.stub(Config, 'for').callThrough()
      .withArgs('api').returns({ ...api, ...settings } as any);
  }

  function expectReadPreference(options: any, mode: string, maxStalenessSeconds?: number) {
    expect(options && options.readPreference, 'readPreference').to.not.equal(undefined);
    expect(options.readPreference.mode).to.equal(mode);
    expect(options.readPreference.maxStalenessSeconds).to.equal(maxStalenessSeconds);
  }

  beforeEach(function() {
    provider = new InternalStateProvider(chain);
    collections = pinCollections(sandbox);
    configure({ readPreference: 'secondaryPreferred', maxStalenessSeconds: 90 });
  });

  afterEach(function() {
    sandbox.restore();
  });

  it('getCoinsForTx reads the tx and its inputs and outputs with the configured preference', async function() {
    await provider.getCoinsForTx({ chain, network, txid });

    expect(collections.tx.findOne.firstCall.args[0]).to.deep.equal({ chain, network, txid });
    expectReadPreference(collections.tx.findOne.firstCall.args[1], 'secondaryPreferred', 90);

    expect(collections.coins.find.callCount).to.equal(2);
    expect(collections.coins.find.firstCall.args[0]).to.deep.equal({ chain, network, spentTxid: txid });
    expect(collections.coins.find.secondCall.args[0]).to.deep.equal({ chain, network, mintTxid: txid });
    for (const call of collections.coins.find.getCalls()) {
      expectReadPreference(call.args[1], 'secondaryPreferred', 90);
    }
  });

  it('getCoinsForTx still reads the tip from the connection default', async function() {
    await provider.getCoinsForTx({ chain, network, txid });

    expect(collections.blocks.findOne.callCount).to.equal(1);
    expect(collections.blocks.findOne.firstCall.args[1]).to.deep.equal({ sort: { height: -1 } });
  });

  it('getBalanceForAddress aggregates with the configured preference', async function() {
    await provider.getBalanceForAddress({ chain, network, address, args: {} } as any);

    const [pipeline, options] = collections.coins.aggregate.firstCall.args;
    expect(pipeline[0]).to.deep.equal({
      $match: { chain, network, address, spentHeight: { $lt: 0 }, mintHeight: { $gt: -3 } }
    });
    expectReadPreference(options, 'secondaryPreferred', 90);
  });

  it('streamAddressTransactions finds with the configured preference', async function() {
    await provider.streamAddressTransactions({ chain, network, address, args: { limit: 10 } } as any);

    const [query, options] = collections.coins.find.firstCall.args;
    expect(query).to.deep.equal({ chain, network, address });
    expect(options.sort).to.deep.equal({ _id: -1 });
    expect(options.limit).to.equal(10);
    expectReadPreference(options, 'secondaryPreferred', 90);
  });

  it('getWalletBalance still aggregates with the connection default', async function() {
    const wallet = { _id: 'wallet-id', chain, network } as any;
    await provider.getWalletBalance({ chain, network, wallet } as any);

    expect(collections.coins.aggregate.callCount).to.equal(1);
    expect(collections.coins.aggregate.firstCall.args[1]).to.deep.equal({});
  });

  it('streamWalletUtxos still finds with the connection default', async function() {
    const wallet = { _id: 'wallet-id', chain, network } as any;
    await provider.streamWalletUtxos({ chain, network, wallet, limit: 5, args: {} } as any);

    expect(collections.coins.find.callCount).to.equal(1);
    expect(collections.coins.find.firstCall.args[1]).to.deep.equal({ limit: 5 });
  });

  it('leaves maxStalenessSeconds unset when only the mode is configured', async function() {
    sandbox.restore();
    collections = pinCollections(sandbox);
    configure({ readPreference: 'nearest' });

    await provider.getBalanceForAddress({ chain, network, address, args: {} } as any);

    expectReadPreference(collections.coins.aggregate.firstCall.args[1], 'nearest', undefined);
  });
});

describe('InternalStateProvider: when configured secondary reads fall back or stay on the connection default', function() {
  before(unitBeforeHelper);
  after(unitAfterHelper);

  const sandbox = sinon.createSandbox();
  let provider: InternalStateProvider;

  const hasReadPreference = (options: any) => Boolean(options && options.readPreference);

  type Side = { tx: any; inputs: number; outputs: number };
  const fullTx = (fields: object = {}) => ({ txid, blockHeight: 100, coinbase: false, inputCount: 2, outputCount: 2, ...fields });
  const coinDocs = (count: number, fields: (i: number) => object) =>
    Array.from({ length: count }, (_, i) => ({ chain, network, address, value: 1, script: Buffer.alloc(0), ...fields(i) }));

  /** `secondary` answers the reads sent with a read preference, `primary` the reads sent without one. */
  function pinTxAndCoins(sides: { secondary: Side; primary: Side }) {
    const sideFor = (options: any) => (hasReadPreference(options) ? sides.secondary : sides.primary);
    const tx = { findOne: sinon.stub().callsFake(async (_query: any, options: any) => sideFor(options).tx) };
    const coins = {
      find: sinon.stub().callsFake((query: any, options: any) => {
        const side = sideFor(options);
        return fakeCursor(
          query.spentTxid
            ? coinDocs(side.inputs, i => ({ mintTxid: 'b'.repeat(64), mintIndex: i, spentTxid: txid }))
            : coinDocs(side.outputs, i => ({ mintTxid: txid, mintIndex: i, spentTxid: '' }))
        );
      })
    };
    sandbox.stub(TransactionStorage, 'collection').get(() => tx);
    sandbox.stub(CoinStorage, 'collection').get(() => coins);
    sandbox.stub(BitcoinBlockStorage, 'collection').get(() => ({ findOne: sinon.stub().resolves({ height: 110 }) }));
    return { tx, coins };
  }

  function configure(settings: object) {
    const api = Config.for('api');
    sandbox.stub(Config, 'for').callThrough()
      .withArgs('api').returns({ ...api, ...settings } as any);
  }

  beforeEach(function() {
    provider = new InternalStateProvider(chain);
    configure({ readPreference: 'secondaryPreferred', maxStalenessSeconds: 90 });
  });

  afterEach(function() {
    sandbox.restore();
  });

  it('getCoinsForTx keeps the secondary result when it has the tx and all its coins', async function() {
    const pinned = pinTxAndCoins({ secondary: { tx: fullTx(), inputs: 2, outputs: 2 }, primary: { tx: null, inputs: 0, outputs: 0 } });

    const { inputs, outputs } = await provider.getCoinsForTx({ chain, network, txid });

    expect([inputs.length, outputs.length]).to.deep.equal([2, 2]);
    expect(pinned.tx.findOne.callCount).to.equal(1);
    expect(pinned.coins.find.callCount).to.equal(2);
  });

  it('getCoinsForTx rereads from the connection default when the secondary has not got the tx yet', async function() {
    const pinned = pinTxAndCoins({ secondary: { tx: null, inputs: 0, outputs: 0 }, primary: { tx: fullTx(), inputs: 2, outputs: 2 } });

    const { inputs, outputs } = await provider.getCoinsForTx({ chain, network, txid });

    expect([inputs.length, outputs.length]).to.deep.equal([2, 2]);
    expect(pinned.tx.findOne.getCalls().map(call => hasReadPreference(call.args[1]))).to.deep.equal([true, false]);
    expect(pinned.coins.find.getCalls().map(call => hasReadPreference(call.args[1]))).to.deep.equal([false, false]);
  });

  it('getCoinsForTx rereads from the connection default when the secondary lacks some inputs', async function() {
    const pinned = pinTxAndCoins({ secondary: { tx: fullTx(), inputs: 1, outputs: 2 }, primary: { tx: fullTx(), inputs: 2, outputs: 2 } });

    const { inputs, outputs } = await provider.getCoinsForTx({ chain, network, txid });

    expect([inputs.length, outputs.length]).to.deep.equal([2, 2]);
    expect(pinned.tx.findOne.callCount).to.equal(2);
    expect(pinned.coins.find.getCalls().map(call => hasReadPreference(call.args[1]))).to.deep.equal([true, true, false, false]);
  });

  it('getCoinsForTx rereads from the connection default when the secondary lacks some outputs', async function() {
    pinTxAndCoins({ secondary: { tx: fullTx(), inputs: 2, outputs: 1 }, primary: { tx: fullTx(), inputs: 2, outputs: 2 } });

    const { inputs, outputs } = await provider.getCoinsForTx({ chain, network, txid });

    expect([inputs.length, outputs.length]).to.deep.equal([2, 2]);
  });

  it('getCoinsForTx expects no input coins for a coinbase tx', async function() {
    const coinbase = fullTx({ coinbase: true, inputCount: 1, outputCount: 1 });
    const pinned = pinTxAndCoins({ secondary: { tx: coinbase, inputs: 0, outputs: 1 }, primary: { tx: null, inputs: 0, outputs: 0 } });

    const { inputs, outputs } = await provider.getCoinsForTx({ chain, network, txid });

    expect([inputs.length, outputs.length]).to.deep.equal([0, 1]);
    expect(pinned.tx.findOne.callCount).to.equal(1);
  });

  it('getCoinsForTx rereads a short tx at the fork height of a chain imported from its parent', async function() {
    sandbox.stub(Config, 'chainConfig').returns({ parentChain: 'BTC', forkHeight: 100 } as any);
    const pinned = pinTxAndCoins({ secondary: { tx: fullTx(), inputs: 1, outputs: 1 }, primary: { tx: fullTx(), inputs: 2, outputs: 2 } });

    const { inputs, outputs } = await provider.getCoinsForTx({ chain, network, txid });

    expect([inputs.length, outputs.length]).to.deep.equal([2, 2]);
    expect(pinned.tx.findOne.callCount).to.equal(2);
  });

  it('getCoinsForTx rereads a short mempool tx on a chain imported from its parent', async function() {
    sandbox.stub(Config, 'chainConfig').returns({ parentChain: 'BTC', forkHeight: 100 } as any);
    const mempoolTx = fullTx({ blockHeight: -1 });
    const pinned = pinTxAndCoins({ secondary: { tx: mempoolTx, inputs: 1, outputs: 1 }, primary: { tx: mempoolTx, inputs: 2, outputs: 2 } });

    await provider.getCoinsForTx({ chain, network, txid });

    expect(pinned.tx.findOne.callCount).to.equal(2);
  });

  it('getCoinsForTx rereads a short pre-fork tx on a chain without a parent chain', async function() {
    sandbox.stub(Config, 'chainConfig').returns({ forkHeight: 200 } as any);
    const pinned = pinTxAndCoins({ secondary: { tx: fullTx(), inputs: 1, outputs: 1 }, primary: { tx: fullTx(), inputs: 2, outputs: 2 } });

    await provider.getCoinsForTx({ chain, network, txid });

    expect(pinned.tx.findOne.callCount).to.equal(2);
  });

  it('getCoinsForTx rereads a short tx on a network missing from the chain config', async function() {
    sandbox.stub(Config, 'chainConfig').returns(undefined as any);
    const pinned = pinTxAndCoins({ secondary: { tx: fullTx(), inputs: 1, outputs: 1 }, primary: { tx: fullTx(), inputs: 2, outputs: 2 } });

    await provider.getCoinsForTx({ chain, network, txid });

    expect(pinned.tx.findOne.callCount).to.equal(2);
  });

  it('streamAddressTransactions returns a non-empty secondary listing without another query', async function() {
    const collections = pinCollections(sandbox);
    const listing = fakeCursor([{ mintTxid: txid, mintIndex: 0 }]);
    collections.coins.find.returns(listing);

    const stream = await provider.streamAddressTransactions({ chain, network, address, args: { limit: 1 } } as any);

    expect(stream).to.equal(listing);
    expect(collections.coins.find.callCount).to.equal(1);
    expect(hasReadPreference(collections.coins.find.firstCall.args[1])).to.equal(true);
  });

  it('getCoinsForTx trusts the coins of a pre-fork tx on a chain imported from its parent', async function() {
    sandbox.stub(Config, 'chainConfig').returns({ parentChain: 'BTC', forkHeight: 101 } as any);
    const pinned = pinTxAndCoins({ secondary: { tx: fullTx(), inputs: 1, outputs: 1 }, primary: { tx: fullTx(), inputs: 2, outputs: 2 } });

    const { inputs, outputs } = await provider.getCoinsForTx({ chain, network, txid });

    expect([inputs.length, outputs.length]).to.deep.equal([1, 1]);
    expect(pinned.tx.findOne.callCount).to.equal(1);
    expect(pinned.coins.find.callCount).to.equal(2);
  });

  it('getCoinsForTx rereads when the secondary has only a pre-fork record of the txid on another chain', async function() {
    sandbox.stub(Config, 'chainConfig').returns({ parentChain: 'BCH', forkHeight: 100 } as any);
    const otherChain = fullTx({ chain: 'BCH', network, blockHeight: 50 });
    const own = fullTx({ chain, network, blockHeight: 150 });
    const pinned = pinTxAndCoins({ secondary: { tx: null, inputs: 0, outputs: 0 }, primary: { tx: own, inputs: 2, outputs: 2 } });
    pinned.tx.findOne.callsFake(async (query: any, options: any) => {
      const records = hasReadPreference(options) ? [otherChain] : [otherChain, own];
      return records.find(record => Object.entries(query).every(([key, value]) => record[key] === value)) || null;
    });

    const { inputs, outputs } = await provider.getCoinsForTx({ chain, network, txid });

    expect([inputs.length, outputs.length]).to.deep.equal([2, 2]);
    expect(pinned.tx.findOne.callCount).to.equal(2);
  });

  it('getCoinsForTx trusts the coins of a genesis tx on a chain imported from its parent', async function() {
    sandbox.stub(Config, 'chainConfig').returns({ parentChain: 'BTC', forkHeight: 100 } as any);
    const genesis = fullTx({ blockHeight: 0 });
    const pinned = pinTxAndCoins({ secondary: { tx: genesis, inputs: 1, outputs: 1 }, primary: { tx: genesis, inputs: 2, outputs: 2 } });

    await provider.getCoinsForTx({ chain, network, txid });

    expect(pinned.tx.findOne.callCount).to.equal(1);
  });

  it('streamAddressTransactions confirms an empty secondary listing on the connection default', async function() {
    const collections = pinCollections(sandbox);
    const empty = fakeCursor([]);
    const listing = fakeCursor([{ mintTxid: txid, mintIndex: 0 }]);
    collections.coins.find.onFirstCall().returns(empty).onSecondCall().returns(listing);

    const stream = await provider.streamAddressTransactions({ chain, network, address, args: { limit: 1 } } as any);

    expect(stream).to.equal(listing);
    expect(collections.coins.find.getCalls().map(call => hasReadPreference(call.args[1]))).to.deep.equal([true, false]);
    expect(collections.coins.find.secondCall.args).to.deep.equal([
      { chain, network, address },
      { sort: { _id: -1 }, limit: 1 }
    ]);
    expect(empty.close.callCount).to.equal(1);
  });

  it('getCoinsForTx still throws when neither read has the tx', async function() {
    pinTxAndCoins({ secondary: { tx: null, inputs: 0, outputs: 0 }, primary: { tx: null, inputs: 0, outputs: 0 } });

    let error: Error | undefined;
    await provider.getCoinsForTx({ chain, network, txid }).catch(err => (error = err));

    expect(error && error.message).to.equal(`No such transaction ${txid}`);
  });

  it('streamAddressTransactions keeps unspent listings on the connection default', async function() {
    const collections = pinCollections(sandbox);

    await provider.streamAddressTransactions({ chain, network, address, args: { unspent: 'true', limit: 10 } } as any);

    expect(collections.coins.find.firstCall.args).to.deep.equal([
      { chain, network, address, spentHeight: { $lt: 0 } },
      { sort: { _id: -1 }, limit: 10 }
    ]);
  });

  it('reuses one read preference while services.api is unchanged, and rebuilds it when it changes', async function() {
    const collections = pinCollections(sandbox);
    const balance = () => provider.getBalanceForAddress({ chain, network, address, args: {} } as any);

    await balance();
    await balance();
    const [first, second] = collections.coins.aggregate.getCalls().map(call => call.args[1]);
    expect(second).to.not.equal(first);
    expect(second.readPreference).to.equal(first.readPreference);

    (Config.for as sinon.SinonStub).withArgs('api').returns({ ...Config.for('api'), readPreference: 'nearest', maxStalenessSeconds: undefined });
    await balance();
    expect(collections.coins.aggregate.thirdCall.args[1].readPreference.mode).to.equal('nearest');
  });
});

describe('StorageService: getFindOptions read preference', function() {
  it('passes on a ReadPreference object and drops anything else', function() {
    const readPreference = new ReadPreference('secondaryPreferred', undefined as any);

    expect(Storage.getFindOptions(CoinStorage, { readPreference }).options.readPreference).to.equal(readPreference);
    expect(Storage.getFindOptions(CoinStorage, { readPreference: 'secondary' as any }).options).to.deep.equal({});
  });
});
