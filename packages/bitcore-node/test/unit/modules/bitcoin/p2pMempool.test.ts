import { expect } from 'chai';
import * as sinon from 'sinon';
import logger from '../../../../src/logger';
import { StateStorage } from '../../../../src/models/state';
import { BitcoinP2PWorker } from '../../../../src/modules/bitcoin/p2p';
import { ChainStateProvider } from '../../../../src/providers/chain-state';
import { unitAfterHelper, unitBeforeHelper } from '../../../helpers/unit';

describe('BitcoinP2PWorker p2p handlers', function() {
  const sandbox = sinon.createSandbox();
  const chain = 'BTC';
  const network = 'regtest';
  const peerInfo = { host: 'peer', port: 8333 };

  before(unitBeforeHelper);
  after(unitAfterHelper);
  afterEach(() => sandbox.restore());

  function createWorker(syncComplete: boolean) {
    const worker: any = new BitcoinP2PWorker({ chain, network, chainConfig: { trustedPeers: [] } as any });
    worker.setupListeners();
    worker.isSyncingNode = true;
    worker.initialSyncComplete = syncComplete;
    sandbox.stub(worker, 'processTransaction').resolves();
    sandbox.stub(worker, 'sync').resolves();
    const transactions: any[] = [];
    worker.events.on('transaction', tx => transactions.push(tx));
    return { worker, transactions };
  }
  const TX = 1; // Inventory.TYPE.TX
  const BLOCK = 2; // Inventory.TYPE.BLOCK
  const hex = (n: number) => n.toString(16).padStart(64, '0');
  const invFor = (type: number, n: number) => ({ type, hash: Buffer.from(hex(n), 'hex').reverse() });
  const sentHashes = (peer: any) => peer.sendMessage.args.flatMap(([msg]) => msg.inventory.map(i => i.type + ':' + Buffer.from(i.hash).reverse().toString('hex')));

  describe('peertx', function() {
    it('imports and announces a relayed tx once', async function() {
      const { worker, transactions } = createWorker(true);
      const tx = { hash: hex(1) };
      worker.pool.emit('peertx', peerInfo, { transaction: tx });
      worker.pool.emit('peertx', peerInfo, { transaction: tx });
      await new Promise(r => setImmediate(r));
      expect(worker.processTransaction.callCount).to.equal(1);
      expect(transactions).to.deep.equal([tx]);
      expect(worker.isCachedInv(TX, tx.hash)).to.equal(true);
    });

    it('ignores a tx that a block already cached', async function() {
      const { worker, transactions } = createWorker(true);
      worker.pool.emit('peerblock', peerInfo, { block: { hash: hex(100), transactions: [{ hash: hex(2) }] } });
      worker.pool.emit('peertx', peerInfo, { transaction: { hash: hex(2) } });
      await new Promise(r => setImmediate(r));
      expect(worker.processTransaction.called).to.equal(false);
      expect(transactions).to.deep.equal([]);
    });

    it('ignores txs when this is not the syncing node', async function() {
      const { worker } = createWorker(true);
      worker.isSyncingNode = false;
      worker.pool.emit('peertx', peerInfo, { transaction: { hash: hex(3) } });
      await new Promise(r => setImmediate(r));
      expect(worker.processTransaction.called).to.equal(false);
      expect(worker.isCachedInv(TX, hex(3))).to.equal(false);
    });

    it('logs and carries on when importing a tx fails', async function() {
      const { worker, transactions } = createWorker(true);
      const error = sandbox.stub(logger, 'error');
      worker.processTransaction.rejects(new Error('write failed'));
      worker.pool.emit('peertx', peerInfo, { transaction: { hash: hex(4) } });
      await new Promise(r => setImmediate(r));
      expect(transactions).to.deep.equal([]);
      expect(error.calledOnce).to.equal(true);
      expect(error.firstCall.args[0]).to.equal('Error in peertx handler:');
    });
  });

  describe('peerblock', function() {
    it('caches the block and each of its txs', function() {
      const { worker } = createWorker(true);
      worker.isSyncingNode = false;
      worker.pool.emit('peerblock', peerInfo, { block: { hash: hex(100), transactions: [{ hash: hex(5) }, { hash: hex(6) }] } });
      expect(worker.isCachedInv(BLOCK, hex(100))).to.equal(true);
      expect(worker.isCachedInv(TX, hex(5))).to.equal(true);
      expect(worker.isCachedInv(TX, hex(6))).to.equal(true);
    });
  });

  describe('peerinv', function() {
    it('requests the invs it has not seen, blocks and txs', function() {
      const { worker } = createWorker(true);
      worker.cacheInv(TX, hex(7));
      worker.cacheInv(BLOCK, hex(8));
      const peer = { ...peerInfo, sendMessage: sandbox.stub() };
      worker.pool.emit('peerinv', peer, {
        inventory: [invFor(TX, 7), invFor(TX, 9), invFor(BLOCK, 8), invFor(BLOCK, 10)]
      });
      expect(sentHashes(peer)).to.deep.equal([`${TX}:${hex(9)}`, `${BLOCK}:${hex(10)}`]);
    });

    it('sends nothing when every inv was seen', function() {
      const { worker } = createWorker(true);
      worker.cacheInv(TX, hex(7));
      const peer = { ...peerInfo, sendMessage: sandbox.stub() };
      worker.pool.emit('peerinv', peer, { inventory: [invFor(TX, 7)] });
      expect(peer.sendMessage.called).to.equal(false);
    });

    it('sends nothing when this is not the syncing node', function() {
      const { worker } = createWorker(true);
      worker.isSyncingNode = false;
      const peer = { ...peerInfo, sendMessage: sandbox.stub() };
      worker.pool.emit('peerinv', peer, { inventory: [invFor(TX, 9)] });
      expect(peer.sendMessage.called).to.equal(false);
    });
  });

  describe('before the initial sync is complete', function() {
    it('does not import, cache or announce a relayed tx', async function() {
      const { worker, transactions } = createWorker(false);
      worker.pool.emit('peertx', peerInfo, { transaction: { hash: hex(20) } });
      await new Promise(r => setImmediate(r));
      expect(worker.processTransaction.called).to.equal(false);
      expect(transactions).to.deep.equal([]);
      expect(worker.isCachedInv(TX, hex(20))).to.equal(false);
    });

    it('imports the same tx when it is relayed again once the sync is complete', async function() {
      const { worker, transactions } = createWorker(false);
      const tx = { hash: hex(21) };
      worker.pool.emit('peertx', peerInfo, { transaction: tx });
      await new Promise(r => setImmediate(r));
      expect(worker.processTransaction.callCount).to.equal(0);
      worker.initialSyncComplete = true;
      worker.pool.emit('peertx', peerInfo, { transaction: tx });
      await new Promise(r => setImmediate(r));
      expect(worker.processTransaction.callCount).to.equal(1);
      expect(transactions).to.deep.equal([tx]);
    });

    it('still caches the txs of a block', function() {
      const { worker } = createWorker(false);
      worker.isSyncingNode = false;
      worker.pool.emit('peerblock', peerInfo, { block: { hash: hex(101), transactions: [{ hash: hex(22) }] } });
      expect(worker.isCachedInv(TX, hex(22))).to.equal(true);
    });

    it('requests blocks but not txs from an inv', function() {
      const { worker } = createWorker(false);
      const peer = { ...peerInfo, sendMessage: sandbox.stub() };
      worker.pool.emit('peerinv', peer, { inventory: [invFor(TX, 23), invFor(BLOCK, 24), invFor(TX, 25)] });
      expect(sentHashes(peer)).to.deep.equal([`${BLOCK}:${hex(24)}`]);
    });

    it('sends nothing when the inv holds only txs', function() {
      const { worker } = createWorker(false);
      const peer = { ...peerInfo, sendMessage: sandbox.stub() };
      worker.pool.emit('peerinv', peer, { inventory: [invFor(TX, 23)] });
      expect(peer.sendMessage.called).to.equal(false);
    });
  });

  describe('a single-thread initial sync', function() {
    it('takes the initial sync as complete once it has finished, so relayed txs are imported', async function() {
      const worker: any = new BitcoinP2PWorker({
        chain,
        network,
        chainConfig: { trustedPeers: [], threads: 0, prefetchSize: 0 } as any
      });
      worker.setupListeners();
      const findOneAndUpdate = sandbox.stub().resolves();
      sandbox.stub(StateStorage, 'collection').value({
        findOne: sandbox.stub().resolves({ initialSyncComplete: [] }),
        findOneAndUpdate
      });
      sandbox.stub(ChainStateProvider, 'getLocalTip').resolves({ height: 100 } as any);
      sandbox.stub(worker, 'getHeadersForSync').resolves([]);
      sandbox.stub(worker, 'processTransaction').resolves();
      worker.isSyncingNode = true;
      expect(worker.initialSyncComplete).to.equal(false);

      expect(await worker.sync()).to.equal(true);

      expect(findOneAndUpdate.calledOnce).to.equal(true);
      expect(worker.initialSyncComplete).to.equal(true);
      worker.pool.emit('peertx', peerInfo, { transaction: { hash: hex(27) } });
      await new Promise(r => setImmediate(r));
      expect(worker.processTransaction.calledOnce).to.equal(true);
    });
  });

  describe('start()', function() {
    function startWorker(findOne: sinon.SinonStub) {
      const worker: any = new BitcoinP2PWorker({ chain, network, chainConfig: { trustedPeers: [] } as any });
      sandbox.stub(StateStorage, 'collection').value({ findOne });
      const connect = sandbox.stub(worker, 'connect').resolves();
      const refresh = sandbox.stub(worker, 'refreshSyncingNode').resolves();
      return { worker, connect, refresh };
    }

    it('takes the initial sync as complete when the state says so, before it connects', async function() {
      const { worker, connect, refresh } = startWorker(sandbox.stub().resolves({ initialSyncComplete: ['ETH:mainnet', `${chain}:${network}`] }));
      let completeAtConnect: boolean | undefined;
      connect.callsFake(async () => { completeAtConnect = worker.initialSyncComplete; });
      await worker.start();
      expect(completeAtConnect).to.equal(true);
      expect(worker.initialSyncComplete).to.equal(true);
      expect(refresh.calledOnce).to.equal(true);
    });

    it('leaves it incomplete when the state does not list this chain and network', async function() {
      const { worker } = startWorker(sandbox.stub().resolves({ initialSyncComplete: ['ETH:mainnet'] }));
      await worker.start();
      expect(worker.initialSyncComplete).to.equal(false);
    });

    it('leaves it incomplete when the state has no initialSyncComplete list', async function() {
      const { worker } = startWorker(sandbox.stub().resolves({}));
      await worker.start();
      expect(worker.initialSyncComplete).to.equal(false);
    });

    it('leaves it incomplete when there is no state yet', async function() {
      const { worker } = startWorker(sandbox.stub().resolves(null));
      await worker.start();
      expect(worker.initialSyncComplete).to.equal(false);
    });

    it('leaves it incomplete, and still starts, when the state can not be read', async function() {
      const error = sandbox.stub(logger, 'error');
      const { worker, connect, refresh } = startWorker(sandbox.stub().rejects(new Error('db down')));
      await worker.start();
      expect(worker.initialSyncComplete).to.equal(false);
      expect(error.calledOnce).to.equal(true);
      expect(error.firstCall.args[0]).to.contain('Error reading the initial sync state');
      expect(connect.calledOnce).to.equal(true);
      expect(refresh.calledOnce).to.equal(true);
    });

    it('imports relayed txs straight away on a restart of a synced node', async function() {
      const { worker } = startWorker(sandbox.stub().resolves({ initialSyncComplete: [`${chain}:${network}`] }));
      worker.setupListeners();
      sandbox.stub(worker, 'processTransaction').resolves();
      await worker.start();
      worker.isSyncingNode = true;
      worker.pool.emit('peertx', peerInfo, { transaction: { hash: hex(26) } });
      await new Promise(r => setImmediate(r));
      expect(worker.processTransaction.calledOnce).to.equal(true);
    });
  });
});
