import * as http from 'http';
import * as net from 'net';
import axios from 'axios';
import { expect } from 'chai';
import sinon from 'sinon';
import { AdapterError, AdapterErrorCode } from '../../../src/providers/chain-state/external/adapters/errors';
import { AlchemyAdapter, AlchemyAssetTransferStream } from '../../../src/providers/chain-state/external/adapters/alchemy';
import { MoralisAdapter } from '../../../src/providers/chain-state/external/adapters/moralis';
import { ExternalApiStream } from '../../../src/providers/chain-state/external/streams/apiStream';
import { EVMTransactionStorage } from '../../../src/providers/chain-state/evm/models/transaction';
import config from '../../../src/config';

// These tests run the external adapters against a local HTTP server instead of
// stubbing axios, so they cover what the HTTP client itself does: headers, request
// bodies, JSON parsing, status handling and timeouts.

// Synthetic values, not taken from any chain
const VALID_TX_HASH = '0xabc123def456abc123def456abc123def456abc123def456abc123def456abc1';
const VALID_ADDRESS = '0x00000000000000000000000000000000000a11ce';
const VALID_FROM = '0x0000000000000000000000000000000000000b0b';

interface RecordedRequest {
  method?: string;
  url?: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

type Handler = (req: RecordedRequest, res: http.ServerResponse) => void;

function sendJson(res: http.ServerResponse, status: number, body: any) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// Never answers, so the client's timeout has to fire
const hang: Handler = () => {};

async function expectAdapterError(promise: Promise<any>, code: AdapterErrorCode, message?: string) {
  try {
    await promise;
  } catch (err: any) {
    expect(err).to.be.instanceOf(AdapterError);
    expect(err.code).to.equal(code);
    if (message !== undefined) {
      expect(err.message).to.equal(message);
    }
    return;
  }
  expect.fail(`expected AdapterError ${code}`);
}

function readAll(stream: NodeJS.ReadableStream): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const items: any[] = [];
    stream.on('data', item => items.push(item));
    stream.on('end', () => resolve(items));
    stream.on('error', reject);
  });
}

function firstError(stream: NodeJS.ReadableStream): Promise<any> {
  return new Promise((resolve, reject) => {
    stream.on('data', () => {});
    stream.on('error', resolve);
    stream.on('end', () => reject(new Error('stream ended without an error')));
  });
}

describe('External adapters over HTTP', function() {
  let server: http.Server;
  let baseUrl: string;
  let handler: Handler;
  let requests: RecordedRequest[];
  let sandbox: sinon.SinonSandbox;
  const savedExternalProviders = config.externalProviders;
  const savedProxy = axios.defaults.proxy;

  before(async function() {
    // The adapters use the default axios instance. Turn its proxy off so an
    // HTTP_PROXY or ALL_PROXY in the environment can't route these requests away
    // from the local server.
    axios.defaults.proxy = false;
    (config as any).externalProviders = {
      ...savedExternalProviders,
      moralis: { apiKey: 'test-moralis-key' },
      alchemy: { apiKey: 'test-alchemy-key' }
    };
    server = http.createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        const recorded = { method: req.method, url: req.url, headers: req.headers, body };
        requests.push(recorded);
        handler(recorded, res);
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  });

  after(async function() {
    axios.defaults.proxy = savedProxy;
    (config as any).externalProviders = savedExternalProviders;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  beforeEach(function() {
    requests = [];
    handler = (_req, res) => sendJson(res, 500, {});
    sandbox = sinon.createSandbox();
    sandbox.stub(EVMTransactionStorage, 'addEffectsToTxs').callsFake(() => {});
    sandbox.stub(EVMTransactionStorage, 'abiDecode').returns(undefined as any);
    sandbox.stub(EVMTransactionStorage, '_apiTransform').callsFake((tx: any) => tx);
  });

  afterEach(function() {
    sandbox.restore();
    // drop sockets left open by requests that timed out
    server.closeAllConnections();
  });

  describe('MoralisAdapter', function() {
    let adapter: MoralisAdapter;

    beforeEach(function() {
      adapter = new MoralisAdapter({ name: 'moralis', priority: 1, requestTimeout: 200 });
      (adapter as any).baseUrl = baseUrl;
    });

    it('should send a GET with the API key and parse the JSON body', async function() {
      handler = (_req, res) => sendJson(res, 200, { block: 18000000, date: '2023-09-01T12:00:00.000Z' });
      const block = await adapter.getBlockNumberByDate({ chainId: '1', date: '2023-09-01T12:00:00.000Z' } as any);
      expect(block).to.equal(18000000);
      expect(requests).to.have.length(1);
      expect(requests[0].method).to.equal('GET');
      expect(requests[0].url).to.equal(`/dateToBlock?chain=0x1&date=${new Date('2023-09-01T12:00:00.000Z').getTime()}`);
      expect(requests[0].headers['x-api-key']).to.equal('test-moralis-key');
      expect(requests[0].headers['content-type']).to.equal('application/json');
      expect(requests[0].body).to.equal('');
    });

    it('should parse a JSON body served without a JSON content type', async function() {
      handler = (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(JSON.stringify({ block: 42 }));
      };
      const block = await adapter.getBlockNumberByDate({ chainId: '1', date: 0 } as any);
      expect(block).to.equal(42);
    });

    it('should fetch and transform a transaction', async function() {
      handler = (_req, res) => sendJson(res, 200, {
        hash: VALID_TX_HASH,
        block_number: '18000000',
        block_hash: '0xblockhash123',
        block_timestamp: '2023-09-01T12:00:00.000Z',
        value: '1000000000000000000',
        gas: '21000',
        gas_price: '20000000000',
        receipt_gas_used: '21000',
        nonce: 5,
        to_address: VALID_ADDRESS,
        from_address: VALID_FROM,
        input: '0x',
        internal_transactions: [],
        transaction_index: 42
      });
      const tx = await adapter.getTransaction({ chain: 'ETH', network: 'mainnet', chainId: '1', txId: VALID_TX_HASH });
      expect(tx).to.exist;
      expect(tx!.txid).to.equal(VALID_TX_HASH);
      expect(tx!.blockHeight).to.equal(18000000);
      expect(requests[0].url).to.equal(`/transaction/${VALID_TX_HASH}?chain=0x1&include=internal_transactions`);
    });

    it('should return undefined for a 200 with an empty body', async function() {
      handler = (_req, res) => {
        res.writeHead(200);
        res.end();
      };
      const tx = await adapter.getTransaction({ chain: 'ETH', network: 'mainnet', chainId: '1', txId: VALID_TX_HASH });
      expect(tx).to.be.undefined;
    });

    it('should return undefined on HTTP 404', async function() {
      handler = (_req, res) => sendJson(res, 404, { message: 'not found' });
      const tx = await adapter.getTransaction({ chain: 'ETH', network: 'mainnet', chainId: '1', txId: VALID_TX_HASH });
      expect(tx).to.be.undefined;
    });

    for (const status of [401, 403]) {
      it(`should throw AUTH on HTTP ${status}`, async function() {
        handler = (_req, res) => sendJson(res, status, {});
        await expectAdapterError(
          adapter.getTransaction({ chain: 'ETH', network: 'mainnet', chainId: '1', txId: VALID_TX_HASH }),
          AdapterErrorCode.AUTH,
          'Moralis: AUTH'
        );
      });
    }

    it('should throw RATE_LIMIT on HTTP 429', async function() {
      handler = (_req, res) => sendJson(res, 429, {});
      await expectAdapterError(adapter.getBlockNumberByDate({ chainId: '1', date: 0 } as any), AdapterErrorCode.RATE_LIMIT, 'Moralis: RATE_LIMIT');
    });

    for (const status of [500, 503]) {
      it(`should throw UPSTREAM with the status on HTTP ${status}`, async function() {
        handler = (_req, res) => sendJson(res, status, {});
        await expectAdapterError(adapter.getBlockNumberByDate({ chainId: '1', date: 0 } as any), AdapterErrorCode.UPSTREAM, `Moralis: HTTP ${status}`);
      });
    }

    it('should throw UPSTREAM with the client message on other 4xx', async function() {
      handler = (_req, res) => sendJson(res, 400, {});
      await expectAdapterError(
        adapter.getBlockNumberByDate({ chainId: '1', date: 0 } as any),
        AdapterErrorCode.UPSTREAM,
        'Moralis: Request failed with status code 400'
      );
    });

    it('should throw TIMEOUT when the server does not answer in time', async function() {
      handler = hang;
      await expectAdapterError(adapter.getBlockNumberByDate({ chainId: '1', date: 0 } as any), AdapterErrorCode.TIMEOUT, 'Moralis: timed out after 200ms');
    });

    it('should throw TIMEOUT when a transaction lookup does not answer in time', async function() {
      handler = hang;
      await expectAdapterError(
        adapter.getTransaction({ chain: 'ETH', network: 'mainnet', chainId: '1', txId: VALID_TX_HASH }),
        AdapterErrorCode.TIMEOUT,
        'Moralis: timed out after 200ms'
      );
    });

    it('should throw UPSTREAM when the connection is refused', async function() {
      const closed = http.createServer();
      await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', () => resolve()));
      const port = (closed.address() as net.AddressInfo).port;
      await new Promise(resolve => closed.close(resolve));
      (adapter as any).baseUrl = `http://127.0.0.1:${port}`;
      await expectAdapterError(
        adapter.getBlockNumberByDate({ chainId: '1', date: 0 } as any),
        AdapterErrorCode.UPSTREAM,
        `Moralis: connect ECONNREFUSED 127.0.0.1:${port}`
      );
    });

    it('healthCheck should be true on 200 and false on an error status', async function() {
      handler = (_req, res) => sendJson(res, 200, { version: '2.2' });
      expect(await adapter.healthCheck()).to.equal(true);
      expect(requests[0].url).to.equal('/web3/version');
      expect(requests[0].headers['x-api-key']).to.equal('test-moralis-key');
      handler = (_req, res) => sendJson(res, 500, {});
      expect(await adapter.healthCheck()).to.equal(false);
    });
  });

  describe('AlchemyAdapter', function() {
    let adapter: AlchemyAdapter;
    const params = { chain: 'ETH', network: 'mainnet', chainId: '1', txId: VALID_TX_HASH };

    beforeEach(function() {
      adapter = new AlchemyAdapter({ name: 'alchemy', priority: 1, requestTimeout: 200 });
      sandbox.stub(adapter as any, 'getBaseUrl').returns(`${baseUrl}/v2/test-alchemy-key`);
    });

    it('should POST JSON-RPC bodies as JSON and parse the results', async function() {
      const results = {
        eth_getTransactionByHash: {
          hash: VALID_TX_HASH, blockNumber: '0x112a880', blockHash: '0xblockhash123',
          value: '0xde0b6b3a7640000', gas: '0x5208', gasPrice: '0x4a817c800',
          nonce: '0x5', to: VALID_ADDRESS, from: VALID_FROM, input: '0x', transactionIndex: '0x2a'
        },
        eth_getTransactionReceipt: {
          gasUsed: '0x5208', effectiveGasPrice: '0x4a817c800', status: '0x1',
          transactionHash: VALID_TX_HASH, blockNumber: '0x112a880', blockHash: '0xblockhash123'
        },
        eth_getBlockByNumber: { timestamp: '0x64f1f400', number: '0x112a880' }
      };
      handler = (req, res) => {
        const rpc = JSON.parse(req.body);
        sendJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result: results[rpc.method] });
      };
      const tx = await adapter.getTransaction(params);
      expect(tx).to.exist;
      expect(tx!.blockHeight).to.equal(18000000);
      expect(tx!.value).to.equal('1000000000000000000');
      expect(requests).to.have.length(3);
      for (const req of requests) {
        expect(req.method).to.equal('POST');
        expect(req.url).to.equal('/v2/test-alchemy-key');
        expect(req.headers['content-type']).to.match(/^application\/json/);
      }
      const bodies = requests.map(r => JSON.parse(r.body));
      expect(bodies.map(b => b.method).sort()).to.deep.equal(['eth_getBlockByNumber', 'eth_getTransactionByHash', 'eth_getTransactionReceipt']);
      expect(bodies.find(b => b.method === 'eth_getTransactionByHash')).to.deep.equal({
        jsonrpc: '2.0', id: 1, method: 'eth_getTransactionByHash', params: [VALID_TX_HASH]
      });
    });

    it('should return undefined when the result is null', async function() {
      handler = (_req, res) => sendJson(res, 200, { jsonrpc: '2.0', id: 1, result: null });
      expect(await adapter.getTransaction(params)).to.be.undefined;
    });

    it('should map a JSON-RPC rate limit error in a 200 to RATE_LIMIT', async function() {
      handler = (_req, res) => sendJson(res, 200, { jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'Too Many Requests' } });
      await expectAdapterError(adapter.getTransaction(params), AdapterErrorCode.RATE_LIMIT, 'Alchemy: rate limited');
    });

    it('should throw RATE_LIMIT on HTTP 429', async function() {
      handler = (_req, res) => sendJson(res, 429, {});
      await expectAdapterError(adapter.getTransaction(params), AdapterErrorCode.RATE_LIMIT, 'Alchemy: rate limited');
    });

    it('should throw AUTH on HTTP 401', async function() {
      handler = (_req, res) => sendJson(res, 401, {});
      await expectAdapterError(adapter.getTransaction(params), AdapterErrorCode.AUTH, 'Alchemy: authentication failed');
    });

    it('should throw UPSTREAM with the status on HTTP 5xx', async function() {
      handler = (_req, res) => sendJson(res, 500, {});
      await expectAdapterError(adapter.getTransaction(params), AdapterErrorCode.UPSTREAM, 'Alchemy: HTTP 500');
    });

    it('should throw TIMEOUT when the server does not answer in time', async function() {
      handler = hang;
      await expectAdapterError(adapter.getTransaction(params), AdapterErrorCode.TIMEOUT, 'Alchemy: request timed out after 200ms');
    });
  });

  describe('AlchemyAssetTransferStream', function() {
    function makeStream() {
      return new AlchemyAssetTransferStream(
        `${baseUrl}/v2/test-alchemy-key`,
        { chain: 'ETH', network: 'mainnet', address: VALID_ADDRESS, args: { pageSize: 10 }, requestTimeout: 200 },
        transfer => transfer.hash
      );
    }

    it('should POST both directions as JSON and follow page keys', async function() {
      handler = (req, res) => {
        const rpc = JSON.parse(req.body);
        const query = rpc.params[0];
        const sends = !!query.fromAddress;
        let transfers: any[] = [];
        let pageKey: string | undefined;
        if (sends && !query.pageKey) {
          transfers = [{ hash: '0x01', category: 'external' }];
          pageKey = 'page2';
        } else if (sends) {
          transfers = [{ hash: '0x03', category: 'external' }];
        } else if (!query.pageKey) {
          transfers = [{ hash: '0x02', category: 'external' }, { hash: '0x01', category: 'erc20' }];
        }
        sendJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result: { transfers, pageKey } });
      };
      const items = await readAll(makeStream());
      expect(items).to.deep.equal(['0x01', '0x02', '0x03']);
      expect(requests).to.have.length(4);
      for (const req of requests) {
        expect(req.method).to.equal('POST');
        expect(req.headers['content-type']).to.match(/^application\/json/);
        expect(JSON.parse(req.body).method).to.equal('alchemy_getAssetTransfers');
      }
    });

    it('should follow a page key returned for receives only', async function() {
      handler = (req, res) => {
        const rpc = JSON.parse(req.body);
        const query = rpc.params[0];
        let transfers: any[] = [];
        let pageKey: string | undefined;
        if (query.toAddress && !query.pageKey) {
          transfers = [{ hash: '0x0a', category: 'external' }];
          pageKey = 'receives2';
        } else if (query.toAddress && query.pageKey === 'receives2') {
          transfers = [{ hash: '0x0b', category: 'external' }];
        }
        sendJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result: { transfers, pageKey } });
      };
      const items = await readAll(makeStream());
      expect(items).to.deep.equal(['0x0a', '0x0b']);
      const queries = requests.map(r => JSON.parse(r.body).params[0]);
      expect(queries.filter(q => q.toAddress).map(q => q.pageKey)).to.deep.equal([undefined, 'receives2']);
      expect(queries.filter(q => q.fromAddress).map(q => q.pageKey)).to.deep.equal([undefined, undefined]);
    });

    it('should emit RATE_LIMIT on HTTP 429', async function() {
      handler = (_req, res) => sendJson(res, 429, {});
      const err = await firstError(makeStream());
      expect(err).to.be.instanceOf(AdapterError);
      expect(err.code).to.equal(AdapterErrorCode.RATE_LIMIT);
    });

    it('should emit UPSTREAM with the status on HTTP 5xx', async function() {
      handler = (_req, res) => sendJson(res, 502, {});
      const err = await firstError(makeStream());
      expect(err).to.be.instanceOf(AdapterError);
      expect(err.code).to.equal(AdapterErrorCode.UPSTREAM);
      expect(err.message).to.equal('Alchemy: HTTP 502');
    });

    it('should emit TIMEOUT when the server does not answer in time', async function() {
      handler = hang;
      const err = await firstError(makeStream());
      expect(err).to.be.instanceOf(AdapterError);
      expect(err.code).to.equal(AdapterErrorCode.TIMEOUT);
    });
  });

  describe('ExternalApiStream', function() {
    it('should send the headers on every page and follow the cursor', async function() {
      handler = (req, res) => {
        if (req.url === '/items?limit=2') {
          sendJson(res, 200, { result: [{ n: 1 }, { n: 2 }], cursor: 'abc' });
        } else if (req.url === '/items?limit=2&cursor=abc') {
          sendJson(res, 200, { result: [{ n: 3 }], cursor: null });
        } else {
          sendJson(res, 404, {});
        }
      };
      const stream = new ExternalApiStream(`${baseUrl}/items?limit=2`, { 'X-API-Key': 'k1' }, { transform: (d: any) => d.n });
      const items = await readAll(stream);
      expect(items).to.deep.equal([1, 2, 3]);
      expect(requests.map(r => r.url)).to.deep.equal(['/items?limit=2', '/items?limit=2&cursor=abc']);
      for (const req of requests) {
        expect(req.method).to.equal('GET');
        expect(req.headers['x-api-key']).to.equal('k1');
      }
    });

    it('should emit the HTTP error with its response status', async function() {
      handler = (_req, res) => sendJson(res, 500, { message: 'boom' });
      const err = await firstError(new ExternalApiStream(`${baseUrl}/items?limit=2`, {}, {}));
      expect(err.isAxiosError).to.equal(true);
      expect(err.response.status).to.equal(500);
      expect(err.response.data).to.deep.equal({ message: 'boom' });
      expect(err.message).to.equal('Request failed with status code 500');
    });
  });

  // Axios tunnels HTTPS requests through a proxy with CONNECT, and its own timeout
  // doesn't cover that handshake. These use a proxy from HTTPS_PROXY that takes the
  // connection and never answers, so only the adapters' deadline can end the request,
  // and only their own tunnel closes the proxy connection when it does.
  describe('through an HTTPS proxy that never answers CONNECT', function() {
    // Every variable proxy-from-env reads, cleared so the environment running the tests can't interfere
    const proxyEnvKeys = [
      'HTTPS_PROXY', 'https_proxy', 'npm_config_https_proxy', 'npm_config_proxy', 'ALL_PROXY', 'all_proxy',
      'NO_PROXY', 'no_proxy', 'npm_config_no_proxy'
    ];
    const savedProxyEnv: { [key: string]: string | undefined } = {};
    let proxy: net.Server;
    let proxySockets: { socket: net.Socket; closed: Promise<void> }[];
    let proxyRequests: string[];

    before(async function() {
      proxy = net.createServer(socket => {
        proxySockets.push({ socket, closed: new Promise(resolve => socket.once('close', () => resolve())) });
        socket.once('data', chunk => proxyRequests.push(chunk.toString().split('\r\n')[0]));
      });
      await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', () => resolve()));
      for (const key of proxyEnvKeys) {
        savedProxyEnv[key] = process.env[key];
        delete process.env[key];
      }
      process.env.HTTPS_PROXY = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`;
      // Axios's default proxy handling, as outside these tests, so axios would tunnel through
      // HTTPS_PROXY itself if the adapters didn't
      axios.defaults.proxy = savedProxy;
    });

    after(async function() {
      axios.defaults.proxy = false;
      for (const key of proxyEnvKeys) {
        if (savedProxyEnv[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = savedProxyEnv[key];
        }
      }
      await new Promise(resolve => proxy.close(resolve));
    });

    beforeEach(function() {
      proxySockets = [];
      proxyRequests = [];
    });

    afterEach(function() {
      for (const { socket } of proxySockets) {
        socket.destroy();
      }
    });

    async function expectPromptAdapterError(promise: Promise<any>, code: AdapterErrorCode, message?: string) {
      const start = Date.now();
      await expectAdapterError(promise, code, message);
      expect(Date.now() - start).to.be.lessThan(2000);
    }

    // The client has to close each proxy connection itself, before afterEach destroys it
    async function expectProxySocketsClosed(count: number) {
      expect(proxySockets).to.have.length(count);
      let timer: NodeJS.Timeout | undefined;
      const stillOpen = new Promise<string>(resolve => {
        timer = setTimeout(() => resolve('open'), 500);
      });
      const result = await Promise.race([Promise.all(proxySockets.map(s => s.closed)).then(() => 'closed'), stillOpen]);
      clearTimeout(timer);
      expect(result, 'proxy connection left open after the deadline').to.equal('closed');
    }

    it('should throw TIMEOUT from a Moralis request and close its proxy connection', async function() {
      const adapter = new MoralisAdapter({ name: 'moralis', priority: 1, requestTimeout: 200 });
      (adapter as any).baseUrl = 'https://moralis.invalid/api/v2.2';
      await expectPromptAdapterError(
        adapter.getTransaction({ chain: 'ETH', network: 'mainnet', chainId: '1', txId: VALID_TX_HASH }),
        AdapterErrorCode.TIMEOUT,
        'Moralis: timed out after 200ms'
      );
      expect(proxyRequests).to.deep.equal(['CONNECT moralis.invalid:443 HTTP/1.1']);
      await expectProxySocketsClosed(1);
    });

    it('should throw TIMEOUT from an Alchemy request and close its proxy connections', async function() {
      const adapter = new AlchemyAdapter({ name: 'alchemy', priority: 1, requestTimeout: 200 });
      sandbox.stub(adapter as any, 'getBaseUrl').returns('https://alchemy.invalid/v2/test-alchemy-key');
      await expectPromptAdapterError(
        adapter.getTransaction({ chain: 'ETH', network: 'mainnet', chainId: '1', txId: VALID_TX_HASH }),
        AdapterErrorCode.TIMEOUT,
        'Alchemy: request timed out after 200ms'
      );
      // getTransaction asks for the transaction and its receipt at once
      expect(proxyRequests).to.deep.equal(['CONNECT alchemy.invalid:443 HTTP/1.1', 'CONNECT alchemy.invalid:443 HTTP/1.1']);
      await expectProxySocketsClosed(2);
    });

    it('should emit TIMEOUT from an Alchemy transfer stream and close its proxy connections', async function() {
      const stream = new AlchemyAssetTransferStream(
        'https://alchemy.invalid/v2/test-alchemy-key',
        { chain: 'ETH', network: 'mainnet', address: VALID_ADDRESS, args: { pageSize: 10 }, requestTimeout: 200 },
        transfer => transfer.hash
      );
      const start = Date.now();
      const err = await firstError(stream);
      expect(Date.now() - start).to.be.lessThan(2000);
      expect(err).to.be.instanceOf(AdapterError);
      expect(err.code).to.equal(AdapterErrorCode.TIMEOUT);
      // One request for sends and one for receives
      expect(proxyRequests).to.deep.equal(['CONNECT alchemy.invalid:443 HTTP/1.1', 'CONNECT alchemy.invalid:443 HTTP/1.1']);
      await expectProxySocketsClosed(2);
    });
  });
});
