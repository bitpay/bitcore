import { expect } from 'chai';
import * as sinon from 'sinon';
import logger from '../../../../src/logger';
import { BitcoinP2PWorker } from '../../../../src/modules/bitcoin/p2p';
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
});
