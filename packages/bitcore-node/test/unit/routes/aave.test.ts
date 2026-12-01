import { expect } from 'chai';
import express from 'express';
import { createServer } from 'http';
import sinon from 'sinon';
import supertest from 'supertest';
import type { BaseEVMStateProvider } from '../../../src/providers/chain-state/evm/api/csp';
import { EVMRouter } from '../../../src/providers/chain-state/evm/api/routes';

describe('Aave route query validation', function() {
  const quote = { result: 'account or reserve data' };
  const provider = {
    getAaveUserAccountData: sinon.stub().resolves(quote),
    getAaveReserveData: sinon.stub().resolves(quote),
    getAaveReserveTokensAddresses: sinon.stub().resolves(quote)
  };
  const app = express();
  app.use(new EVMRouter(provider as unknown as BaseEVMStateProvider, 'ETH').getRouter());
  const server = createServer(app);
  const request = supertest(server);
  const address = '0x' + '1'.repeat(40);

  before(() => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)));
  after(() => new Promise<void>(resolve => server.close(() => resolve())));

  for (const [path, method] of [
    ['account', 'getAaveUserAccountData'],
    ['reserve', 'getAaveReserveData'],
    ['reserve-tokens', 'getAaveReserveTokensAddresses']
  ] as const) {
    const url = `/api/ETH/mainnet/aave/${path}/${address}`;
    it(`rejects non-string versions for ${path} and preserves valid versions`, async () => {
      for (const query of ['version[toString]=x', 'version[]=v3']) {
        await request.get(`${url}?${query}`).timeout(1000).expect(400);
      }
      expect(provider[method].called).to.equal(false);

      for (const [query, version] of [['', 'v3'], ['?version=', 'v3'], ['?version=V2', 'v2']]) {
        await request.get(url + query).expect(200, quote);
        expect(provider[method].lastCall.args[0].version).to.equal(version);
      }
    });
  }
});
