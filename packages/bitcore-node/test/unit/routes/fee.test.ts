import { expect } from 'chai';
import express from 'express';
import { createServer } from 'http';
import sinon from 'sinon';
import supertest from 'supertest';
import config from '../../../src/config';
import { ChainStateProvider } from '../../../src/providers/chain-state';
import { feeRoute } from '../../../src/routes/api/fee';

// Use the real Express query parser and route without starting chain services.
describe('Fee route', function() {
  const app = express();
  app.use('/api/:chain/:network/fee', feeRoute.router);
  const server = createServer(app);
  const request = supertest(server);
  const sandbox = sinon.createSandbox();
  let getFee: sinon.SinonStub;
  let now = Date.now();
  const quote = { feerate: 0.0002, blocks: 2 };

  before(() => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)));
  after(() => new Promise<void>(resolve => server.close(() => resolve())));

  beforeEach(() => {
    now += 20000;
    sandbox.stub(Date, 'now').callsFake(() => now);
    sandbox.stub(config, 'chains').value({
      BTC: { regtest: { defaultFeeMode: 'CONSERVATIVE' } },
      LTC: { regtest: { defaultFeeMode: 'CONSERVATIVE' } }
    });
    getFee = sandbox.stub(ChainStateProvider, 'getFee').resolves({ ...quote });
  });

  afterEach(() => sandbox.restore());

  for (const parameter of ['mode', 'txType', 'signatures']) {
    const value = parameter === 'mode' ? 'ECONOMICAL' : '2';
    for (const query of [`${parameter}[]=${value}`, `${parameter}[value]=x`, `${parameter}[toString]=x`]) {
      it(`rejects malformed ${query} before requesting or caching a fee`, async () => {
        await request.get(`/api/BTC/regtest/fee/2?${query}`).timeout(1000).expect(400);
        expect(getFee.called).to.equal(false);
        const response = await request.get('/api/BTC/regtest/fee/2').expect(200);
        expect(response.body).to.deep.equal(quote);
        expect(getFee.calledOnce).to.equal(true);
      });
    }
  }

  it('preserves the configured mode and default signature count', async () => {
    const response = await request.get('/api/BTC/regtest/fee/2').expect(200);
    expect(response.body).to.deep.equal(quote);
    expect(getFee.firstCall.args[0]).to.deep.equal({
      chain: 'BTC', network: 'regtest', target: 2, mode: 'CONSERVATIVE', txType: undefined, signatures: 1
    });
  });

  it('preserves explicit modes and EVM transaction types', async () => {
    await request.get('/api/BTC/regtest/fee/2?mode=economical').expect(200);
    expect(getFee.lastCall.args[0].mode).to.equal('ECONOMICAL');
    await request.get('/api/ETH/regtest/fee/2?mode=economical&txType=2&signatures=3').expect(200);
    expect(getFee.lastCall.args[0]).to.deep.equal({
      chain: 'ETH', network: 'regtest', target: 2, mode: undefined, txType: '2', signatures: 1
    });
  });

  it('drops txType unless it is 2 on an EVM chain so quotes are shared', async () => {
    await request.get('/api/ETH/regtest/fee/3?txType=0').expect(200);
    expect(getFee.lastCall.args[0].txType).to.equal(undefined);
    await request.get('/api/ETH/regtest/fee/3').expect(200); // txType=0
    expect(getFee.callCount).to.equal(1); // ETH txType=0 and none share cache key, so only 1 call to getFee
    getFee.resetHistory();
    await request.get('/api/BTC/regtest/fee/3?txType=2').expect(200);
    expect(getFee.lastCall.args[0].txType).to.equal(undefined);
    await request.get('/api/BTC/regtest/fee/3?txType=0').expect(200);
    expect(getFee.lastCall.args[0].txType).to.equal(undefined);
    expect(getFee.callCount).to.equal(1); // txType is dropped for BTC, so cache hit on 2nd call
    getFee.resetHistory();
    await request.get('/api/ETH/regtest/fee/3?txType=2').expect(200);
    expect(getFee.callCount).to.equal(1); // ETH txType=2 is a new cache key
    expect(getFee.lastCall.args[0].txType).to.equal('2');
  });

  it('shares non-Solana quotes regardless of the scalar signature count', async () => {
    for (const chain of ['BTC', 'ETH']) {
      for (const signatures of ['', '13', '0', 'abc']) {
        await request.get(`/api/${chain}/regtest/fee/4?signatures=${signatures}`).expect(200);
      }
    }
    expect(getFee.callCount).to.equal(2);
  });

  it('preserves empty optional values and the signature default', async () => {
    await request.get('/api/BTC/regtest/fee/2?mode=&txType=&signatures=').expect(200);
    expect(getFee.lastCall.args[0]).to.include({ mode: 'CONSERVATIVE', signatures: 1, txType: '' });
  });

  it('rejects unsupported scalar modes and transaction types without calling the provider', async () => {
    await request.get('/api/BTC/regtest/fee/2?mode=invalid').expect(400);
    await request.get('/api/ETH/regtest/fee/2?txType=1').expect(400);
    expect(getFee.called).to.equal(false);
  });

  it('rejects non-finite, fractional and out-of-range targets before requesting a fee', async () => {
    for (const target of ['abc', '%20', 'NaN', 'Infinity', '-1', '101', '2.5']) {
      const response = await request.get(`/api/BTC/regtest/fee/${target}`);
      expect(response.status, target).to.equal(400);
    }
    expect(getFee.called).to.equal(false);
  });

  it('preserves the existing target boundaries', async () => {
    for (const target of [0, 100]) {
      await request.get(`/api/BTC/regtest/fee/${target}`).expect(200);
      expect(getFee.lastCall.args[0].target).to.equal(target);
    }
  });

  it('rejects invalid signature counts before requesting or caching a fee', async () => {
    for (const signatures of ['abc', 'Infinity', '-5', '0', '1.5', '13']) {
      const response = await request.get(`/api/SOL/regtest/fee/4?signatures=${signatures}`);
      expect(response.status, signatures).to.equal(400);
    }
    expect(getFee.called).to.equal(false);
    await request.get('/api/SOL/regtest/fee/4?signatures=12').expect(200);
    expect(getFee.calledOnce).to.equal(true);
    expect(getFee.firstCall.args[0].signatures).to.equal(12);
  });

  it('shares a quote across equivalent numeric inputs and preserves ten-second freshness', async () => {
    for (const path of ['/fee/2', '/fee/02?signatures=1', '/fee/2.0?signatures=01', '/fee/2e0?signatures=1.0']) {
      await request.get('/api/SOL/regtest' + path).expect(200);
    }
    expect(getFee.calledOnce).to.equal(true);
    now += 10001;
    await request.get('/api/SOL/regtest/fee/2').expect(200);
    expect(getFee.calledTwice).to.equal(true);
  });

  it('retries an unavailable fee estimate on the next request', async () => {
    getFee.onFirstCall().resolves(undefined);
    await request.get('/api/BTC/regtest/fee/2').expect(404);
    const response = await request.get('/api/BTC/regtest/fee/2').expect(200);
    expect(response.body).to.deep.equal(quote);
    expect(getFee.calledTwice).to.equal(true);
  });

  it('evicts old quotes while retaining recently used quotes when the cache fills', async function() {
    this.timeout(30000);
    // Use valid inputs and the real HTTP/cache boundary rather than mocking LRU eviction.
    const paths: string[] = [];
    // Need >6000 paths to exhaust the cache size (max 6000). (6 * 101 * 12 = 7272)
    for (const network of ['mainnet', 'testnet', 'devnet', 'regtest', 'local', 'staging']) {
      // Route caps the target at 100
      for (let target = 0; target <= 100; target++) {
        // SOL accepts at most 12 signatures
        for (let signatures = 1; signatures <= 12; signatures++) {
          paths.push(`/api/SOL/${network}/fee/${target}?signatures=${signatures}`);
        }
      }
    }
    const [cold, hot] = paths;
    await request.get(cold).expect(200);
    await request.get(hot).expect(200);
    for (let start = 2; start < 6000; start += 50) {
      await Promise.all(paths.slice(start, Math.min(start + 50, 6000)).map(path => request.get(path).expect(200)));
    }
    expect(getFee.callCount).to.equal(6000);
    await request.get(hot).expect(200);
    expect(getFee.callCount).to.equal(6000);
    await request.get(paths[6000]).expect(200);
    expect(getFee.callCount).to.equal(6001);
    await request.get(hot).expect(200);
    expect(getFee.callCount).to.equal(6001);
    await request.get(cold).expect(200);
    expect(getFee.callCount).to.equal(6002);
  });
});
