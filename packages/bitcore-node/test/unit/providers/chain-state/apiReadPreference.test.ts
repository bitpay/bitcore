import { expect } from 'chai';
import * as sinon from 'sinon';
import { BitcoinBlockStorage } from '../../../../src/models/block';
import { CoinStorage } from '../../../../src/models/coin';
import { TransactionStorage } from '../../../../src/models/transaction';
import { InternalStateProvider } from '../../../../src/providers/chain-state/internal/internal';
import { Config } from '../../../../src/services/config';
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
    expect(collections.tx.findOne.firstCall.args[0]).to.deep.equal({ txid });
    expect((collections.tx.findOne.firstCall.args[1] || {}).readPreference).to.equal(undefined);

    expect(collections.coins.find.callCount).to.equal(2);
    expect(collections.coins.find.firstCall.args[0]).to.deep.equal({ chain, network, spentTxid: txid });
    expect(collections.coins.find.secondCall.args[0]).to.deep.equal({ chain, network, mintTxid: txid });
    for (const call of collections.coins.find.getCalls()) {
      expect((call.args[1] || {}).readPreference).to.equal(undefined);
    }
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

    expect(collections.tx.findOne.firstCall.args[0]).to.deep.equal({ txid });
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
