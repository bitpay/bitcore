import { expect } from 'chai';
import express from 'express';
import { createServer } from 'http';
import sinon from 'sinon';
import supertest from 'supertest';
import { CacheStorage } from '../../../src/models/cache';
import { ChainStateProvider } from '../../../src/providers/chain-state';
import { BaseSVMStateProvider } from '../../../src/providers/chain-state/svm/api/csp';
import { feeRoute } from '../../../src/routes/api/fee';
import { resetDatabase } from '../../helpers';
import { intBeforeHelper } from '../../helpers/integration';

// Exercise the real SVM fee implementation and Mongo cache with a controlled RPC boundary.
describe('Fee route SVM cache boundary', function() {
  this.timeout(15000);
  const sandbox = sinon.createSandbox();
  const app = express();
  app.use('/api/:chain/:network/fee', feeRoute.router);
  const server = createServer(app);
  const request = supertest(server);
  let getRpc: sinon.SinonStub;
  let getTip: sinon.SinonStub;

  before(async () => {
    await intBeforeHelper();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  });
  after(() => new Promise<void>(resolve => server.close(() => resolve())));
  beforeEach(async () => {
    await resetDatabase();
    const provider = Object.create(BaseSVMStateProvider.prototype) as BaseSVMStateProvider;
    provider.chain = 'SOL';
    getTip = sinon.stub().resolves({ height: 1 });
    getRpc = sandbox.stub(provider, 'getRpc').resolves({
      rpc: { getTip }, connection: { getBlock: sinon.stub().resolves({ transactions: [] }) }
    } as any);
    sandbox.stub(ChainStateProvider, 'getFee').callsFake(params => provider.getFee(params));
  });
  afterEach(() => sandbox.restore());

  it('rejects invalid counts without RPC calls or persisted fees and stores a valid positive quote afterward', async () => {
    for (const signatures of [-5, 13]) {
      await request.get(`/api/SOL/regtest/fee/37?signatures=${signatures}`).expect(400);
    }
    expect(getRpc.called).to.equal(false);
    expect(await CacheStorage.collection.countDocuments({})).to.equal(0);
    const response = await request.get('/api/SOL/regtest/fee/37?signatures=12').expect(200);
    // With no transactions to sample, SVM's existing fallback is 5000 lamports per signature.
    expect(response.body).to.deep.equal({ feerate: 60000, blocks: 37 });
    const stored = await CacheStorage.collection.findOne({ key: 'getFee-SOL-regtest-37-12' });
    expect(stored!.value).to.deep.equal(response.body);
  });

  it('does not persist RPC failures and recovers from cold and expired caches', async () => {
    getTip.onFirstCall().rejects(new Error('RPC unavailable'));
    await request.get('/api/SOL/regtest/fee/38?signatures=2').expect(500);
    expect(await CacheStorage.collection.countDocuments({})).to.equal(0);
    const response = await request.get('/api/SOL/regtest/fee/38?signatures=2').expect(200);
    expect(response.body).to.deep.equal({ feerate: 10000, blocks: 38 });
    const stored = await CacheStorage.collection.findOne({ key: 'getFee-SOL-regtest-38-2' });
    expect(stored!.value).to.deep.equal(response.body);

    const expiredAt = Date.now() + 60001;
    sandbox.stub(Date, 'now').returns(expiredAt);
    getTip.rejects(new Error('RPC unavailable after expiry'));
    await request.get('/api/SOL/regtest/fee/38?signatures=2').expect(500);
    expect(await CacheStorage.collection.countDocuments({})).to.equal(0);
    getTip.resolves({ height: 1 });
    const recovered = await request.get('/api/SOL/regtest/fee/38?signatures=2').expect(200);
    expect(recovered.body).to.deep.equal(response.body);
    expect((await CacheStorage.collection.findOne({ key: 'getFee-SOL-regtest-38-2' }))!.value).to.deep.equal(recovered.body);
  });
});
