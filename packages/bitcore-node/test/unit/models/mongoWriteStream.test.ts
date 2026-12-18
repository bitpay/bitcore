import { expect } from 'chai';
import { Readable } from 'stream';
import sinon from 'sinon';
import { CoinStorage } from '../../../src/models/coin';
import { MongoWriteStream, TransactionStorage } from '../../../src/models/transaction';
import { Config } from '../../../src/services/config';
import { unitAfterHelper, unitBeforeHelper } from '../../helpers/unit';

type FakeCollection = { calls: Array<{ ops: any[]; options: any }>; bulkWrite: (ops: any[], options?: any) => Promise<any> };

function fakeCollection(fail?: (ops: any[]) => boolean): FakeCollection {
  const calls: FakeCollection['calls'] = [];
  return {
    calls,
    bulkWrite: async (ops, options) => {
      calls.push({ ops, options });
      if (fail && fail(ops)) {
        throw new Error('bulkWrite failed');
      }
      return {};
    }
  };
}

const makeOps = (count: number, offset = 0) => Array.from({ length: count }, (_, i) => ({ id: offset + i }));

// Pipes the batches through a MongoWriteStream and resolves with the batches that came out the other side.
function run(collection: FakeCollection, batches: any[][]): Promise<any[][]> {
  return new Promise((resolve, reject) => {
    const source = new Readable({ objectMode: true, read: () => {} });
    const out = new Array<any[]>();
    const writer = new MongoWriteStream(collection as any);
    writer.on('error', reject);
    source
      .pipe(writer)
      .on('data', batch => out.push(batch))
      .on('finish', () => resolve(out));
    for (const batch of batches) {
      source.push(batch);
    }
    source.push(null);
  });
}

describe('MongoWriteStream', function() {
  const sandbox = sinon.createSandbox();
  before(unitBeforeHelper);
  after(unitAfterHelper);
  beforeEach(() => {
    // the chunk counts below assume this pool size, so pin it instead of reading the default
    sandbox.stub(Config, 'get').returns({ ...Config.get(), maxPoolSize: 50 });
  });
  afterEach(() => sandbox.restore());

  it('should pass each batch through unchanged', async () => {
    const collection = fakeCollection();
    const batches = [makeOps(10), makeOps(3, 10)];
    const out = await run(collection, batches);
    expect(out).to.deep.equal(batches);
  });

  it('should write every op exactly once, in order', async () => {
    const collection = fakeCollection();
    const ops = makeOps(5000);
    await run(collection, [ops]);
    const written = collection.calls.flatMap(c => c.ops);
    expect(written).to.deep.equal(ops);
  });

  it('should not write an empty batch', async () => {
    const collection = fakeCollection();
    await run(collection, [[]]);
    expect(collection.calls).to.have.length(0);
  });

  it('should split a batch of 50000 ops into 50 parallel writes of 1000', async () => {
    const collection = fakeCollection();
    await run(collection, [makeOps(50000)]);
    expect(collection.calls).to.have.length(50);
    expect(collection.calls.every(c => c.ops.length === 1000)).to.equal(true);
  });

  it('should write the batches of a stream one after another', async () => {
    const collection = fakeCollection();
    await run(collection, [makeOps(50000), makeOps(5, 50000)]);
    const written = collection.calls.flatMap(c => c.ops);
    expect(written.slice(0, 50000)).to.deep.equal(makeOps(50000));
    expect(written.slice(50000)).to.deep.equal(makeOps(5, 50000));
  });

  it('should write a batch of 30 ops as one bulkWrite', async () => {
    const collection = fakeCollection();
    await run(collection, [makeOps(30)]);
    expect(collection.calls).to.have.length(1);
    expect(collection.calls[0].ops).to.have.length(30);
  });

  it('should not write chunks smaller than 100 ops except the last', async () => {
    const collection = fakeCollection();
    await run(collection, [makeOps(1000)]);
    expect(collection.calls).to.have.length(10);
    expect(collection.calls.every(c => c.ops.length === 100)).to.equal(true);
    const collection2 = fakeCollection();
    await run(collection2, [makeOps(201)]);
    expect(collection2.calls.map(c => c.ops.length)).to.deep.equal([100, 100, 1]);
  });

  it('should write unordered', async () => {
    const collection = fakeCollection();
    await run(collection, [makeOps(30), makeOps(5000)]);
    expect(collection.calls.length).to.be.greaterThan(1);
    expect(collection.calls.every(c => c.options && c.options.ordered === false)).to.equal(true);
  });

  it('should emit an error and stop when a bulkWrite fails', async () => {
    const collection = fakeCollection(ops => ops.some(op => op.id === 600));
    let error: Error | undefined;
    await new Promise<void>(resolve => {
      const source = new Readable({ objectMode: true, read: () => {} });
      const writer = new MongoWriteStream(collection as any);
      writer.on('error', err => {
        error = err;
        resolve();
      });
      source.pipe(writer).on('data', () => {});
      source.push(makeOps(1000));
      source.push(makeOps(5, 5000));
      source.push(null);
    });
    expect(error && error.message).to.equal('bulkWrite failed');
    // the batch after the failed one is never written
    expect(collection.calls.some(c => c.ops.some(op => op.id === 5000))).to.equal(false);
  });

  describe('batchImport', () => {
    const batchImportParams = { txs: [], height: 1, chain: 'BTC', network: 'regtest', initialSyncComplete: false };
    const op = (stage: string) => ({ stage, updateOne: { filter: {}, update: { $set: {} } } });

    // Replaces the three op streams with fixed ops tagged by stage, and the two collections with fakes.
    function stubStages(coins: FakeCollection, txs: FakeCollection) {
      sandbox.stub(CoinStorage, 'collection').get(() => coins);
      sandbox.stub(TransactionStorage, 'collection').get(() => txs);
      sandbox.stub(TransactionStorage, 'streamMintOps').callsFake((async (params: any) => {
        params.mintStream.push([op('mint')]);
        params.mintStream.push(null);
      }) as any);
      sandbox.stub(TransactionStorage, 'streamSpendOps').callsFake(((params: any) => {
        params.spentStream.push([op('spend'), op('spend')]);
        params.spentStream.push(null);
      }) as any);
      sandbox.stub(TransactionStorage, 'streamTxOps').callsFake((async (params: any) => {
        params.txStream.push([op('tx'), op('tx'), op('tx')]);
        params.txStream.push(null);
      }) as any);
    }

    async function batchImportError(): Promise<Error | undefined> {
      try {
        await TransactionStorage.batchImport(batchImportParams);
      } catch (err) {
        return err as Error;
      }
      return undefined;
    }

    it('should reject when the mint stage write fails', async () => {
      stubStages(fakeCollection(ops => ops[0].stage === 'mint'), fakeCollection());
      sandbox.stub(TransactionStorage, 'pruneMempool').resolves();
      const error = await batchImportError();
      expect(error && error.message).to.equal('bulkWrite failed');
    });

    it('should reject when the spend stage write fails', async () => {
      stubStages(fakeCollection(ops => ops[0].stage === 'spend'), fakeCollection());
      sandbox.stub(TransactionStorage, 'pruneMempool').resolves();
      const error = await batchImportError();
      expect(error && error.message).to.equal('bulkWrite failed');
    });

    it('should reject when the tx stage write fails', async () => {
      stubStages(fakeCollection(), fakeCollection(() => true));
      sandbox.stub(TransactionStorage, 'pruneMempool').resolves();
      const error = await batchImportError();
      expect(error && error.message).to.equal('bulkWrite failed');
    });

    it('should reject when a stage before the writer fails', async () => {
      stubStages(fakeCollection(), fakeCollection());
      sandbox.stub(TransactionStorage, 'pruneMempool').rejects(new Error('prune failed'));
      const error = await batchImportError();
      expect(error && error.message).to.equal('prune failed');
    });

    it('should resolve once the mint, spend and tx stages have written', async () => {
      const coins = fakeCollection();
      const txs = fakeCollection();
      stubStages(coins, txs);
      sandbox.stub(TransactionStorage, 'pruneMempool').resolves();
      await TransactionStorage.batchImport(batchImportParams);
      expect(coins.calls.map(c => c.ops.length)).to.deep.equal([1, 2]);
      expect(txs.calls.map(c => c.ops.length)).to.deep.equal([3]);
    });
  });
});
