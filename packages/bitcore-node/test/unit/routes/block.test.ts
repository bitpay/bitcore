import { expect } from 'chai';
import express from 'express';
import { createServer } from 'http';
import sinon from 'sinon';
import { Readable } from 'stream';
import supertest from 'supertest';
import { ChainStateProvider } from '../../../src/providers/chain-state';
import { blockRoute } from '../../../src/routes/api/block';

describe('Block route query validation', function() {
  const app = express();
  app.use('/api/:chain/:network/block', blockRoute.router);
  const server = createServer(app);
  const request = supertest(server);
  const sandbox = sinon.createSandbox();
  let streamBlocks: sinon.SinonStub;
  const url = '/api/BTC/regtest/block';

  before(() => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)));
  after(() => new Promise<void>(resolve => server.close(() => resolve())));
  beforeEach(() => {
    streamBlocks = sandbox.stub(ChainStateProvider, 'streamBlocks').callsFake(async () => Readable.from(['{"height":1}']));
  });
  afterEach(() => sandbox.restore());

  it('rejects non-string limits before streaming, then serves a valid request', async () => {
    for (const query of ['limit[toString]=x', 'limit[]=3']) {
      await request.get(`${url}?${query}`).timeout(1000).expect(400);
    }
    expect(streamBlocks.called).to.equal(false);

    const response = await request.get(`${url}?limit=3`).expect(200);
    expect(response.body).to.deep.equal([{ height: 1 }]);
    expect(streamBlocks.firstCall.args[0].args.limit).to.equal(3);
  });

  it('preserves omitted/empty limits and the non-numeric scalar fallback', async () => {
    for (const [query, limit] of [['', undefined], ['?limit=', ''], ['?limit=abc', undefined]]) {
      await request.get(url + query).expect(200);
      expect(streamBlocks.lastCall.args[0].args.limit).to.equal(limit);
    }
  });
});
