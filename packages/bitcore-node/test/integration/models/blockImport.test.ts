import { expect } from 'chai';
import { BitcoinBlockStorage } from '../../../src/models/block';
import { CoinStorage } from '../../../src/models/coin';
import { TransactionStorage } from '../../../src/models/transaction';
import { ChainStateProvider } from '../../../src/providers/chain-state';
import { Libs } from '../../../src/providers/libs';
import { resetDatabase } from '../../helpers';
import { intAfterHelper, intBeforeHelper } from '../../helpers/integration';

const lib = Libs.get('BTC').lib;
const chain = 'BTC';
const network = 'regtest';
const PREV_HASH = 'bb'.repeat(32);
const PREV_HEIGHT = 100;
const address = new lib.PrivateKey(undefined, network).toAddress().toString();

describe('Block import', function() {
  // eslint-disable-next-line @typescript-eslint/no-this-alias
  const suite = this;
  this.timeout(30000);

  before(intBeforeHelper);
  after(() => intAfterHelper(suite));
  beforeEach(resetDatabase);

  const coinbase = (seed: number) => {
    const tx = new lib.Transaction();
    tx.uncheckedAddInput(
      new lib.Transaction.Input({
        prevTxId: Buffer.alloc(32),
        outputIndex: 0xffffffff,
        sequenceNumber: 0xffffffff,
        script: lib.Script.fromBuffer(Buffer.from(seed.toString(16).padStart(4, '0'), 'hex'))
      })
    );
    return tx.to(address, 5000);
  };

  const spend = (prevTxId: string, satoshis: number, outputAmount: number) =>
    new lib.Transaction()
      .from({ txId: prevTxId, outputIndex: 0, script: lib.Script.buildPublicKeyHashOut(address), satoshis })
      .to(address, outputAmount);

  const makeBlock = (prevHash: string, seed: number, txs: any[] = []) =>
    new lib.Block({
      header: { version: 1, prevHash, merkleRoot: 'cc'.repeat(32), time: 1700000000 + seed, bits: 0x207fffff, nonce: seed },
      transactions: [coinbase(seed), ...txs]
    });

  const seedPrevBlock = (extra = {}) =>
    BitcoinBlockStorage.collection.insertOne({
      chain,
      network,
      hash: PREV_HASH,
      height: PREV_HEIGHT,
      version: 1,
      merkleRoot: 'cc'.repeat(32),
      time: new Date(1600000000000),
      timeNormalized: new Date(1600000000000),
      bits: 0x207fffff,
      nonce: 1,
      transactionCount: 1,
      size: 200,
      reward: 5000,
      previousBlockHash: 'aa'.repeat(32),
      nextBlockHash: '',
      processed: true,
      ...extra
    } as any);

  const seedCoin = (mintTxid: string, value: number) =>
    CoinStorage.collection.insertOne({
      chain,
      network,
      mintTxid,
      mintIndex: 0,
      mintHeight: 1,
      coinbase: false,
      value,
      address,
      script: Buffer.alloc(25),
      spentHeight: -2,
      wallets: []
    } as any);

  // spends of seeded coins with fees 1000, 1000 and 3000, and one spend with no coin in the db (fee 0)
  const feeTxs = async () => {
    const funding = ['11', '22', '33'].map(c => c.repeat(32));
    await seedCoin(funding[0], 10000);
    await seedCoin(funding[1], 10000);
    await seedCoin(funding[2], 20000);
    return [
      spend(funding[0], 10000, 9000),
      spend(funding[1], 10000, 9000),
      spend(funding[2], 20000, 17000),
      spend('44'.repeat(32), 10000, 9000)
    ];
  };

  describe('addBlock', () => {
    it('links the previous block, sets height and processed, and stores feeData', async () => {
      await seedPrevBlock();
      const txs = await feeTxs();
      const block = makeBlock(PREV_HASH, 1, txs);
      const size = txs[0].toBuffer().length;
      const rate = 1000 / size;

      await BitcoinBlockStorage.addBlock({ block, chain, network, initialSyncComplete: false });

      const prev = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: PREV_HASH });
      expect(prev!.nextBlockHash).to.equal(block.hash);
      const stored = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: block.hash });
      expect(stored!.height).to.equal(PREV_HEIGHT + 1);
      expect(stored!.processed).to.equal(true);
      expect(stored!.nextBlockHash).to.equal('');
      expect(stored!.transactionCount).to.equal(5);
      // rates sorted: 0 (no coin), rate, rate, 3 * rate
      expect(stored!.feeData!.feeTotal).to.equal(5000);
      expect(stored!.feeData!.mean).to.be.closeTo((rate + rate + 3 * rate) / 4, 1e-12);
      expect(stored!.feeData!.median).to.be.closeTo(rate, 1e-12);
      expect(stored!.feeData!.mode).to.be.closeTo(rate, 1e-12);
    });

    it('stores the same feeData the API computes for the block', async () => {
      await seedPrevBlock();
      const block = makeBlock(PREV_HASH, 2, await feeTxs());

      await BitcoinBlockStorage.addBlock({ block, chain, network, initialSyncComplete: false });

      const stored = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: block.hash });
      const apiFee = await ChainStateProvider.getBlockFee({ chain, network, blockId: block.hash });
      expect(stored!.feeData).to.deep.equal(apiFee);
      // and both match the values worked out by hand: rates 0 (no coin), r, r and 3r
      const rate = 1000 / block.transactions[1].toBuffer().length;
      expect(stored!.feeData!.feeTotal).to.equal(5000);
      expect(stored!.feeData!.mean).to.be.closeTo(1.25 * rate, 1e-12);
      expect(stored!.feeData!.median).to.be.closeTo(rate, 1e-12);
      expect(stored!.feeData!.mode).to.be.closeTo(rate, 1e-12);
    });

    it('computes the same feeData from a height as from a hash', async () => {
      await seedPrevBlock();
      const block = makeBlock(PREV_HASH, 15, await feeTxs());
      await BitcoinBlockStorage.addBlock({ block, chain, network, initialSyncComplete: false });

      const byHeight = await ChainStateProvider.getBlockFee({ chain, network, blockId: String(PREV_HEIGHT + 1) });

      const stored = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: block.hash });
      expect(byHeight).to.deep.equal(stored!.feeData);
      expect(byHeight.feeTotal).to.equal(5000);
    });

    it('stores zero feeData for a coinbase-only block', async () => {
      await seedPrevBlock();
      const block = makeBlock(PREV_HASH, 3);

      await BitcoinBlockStorage.addBlock({ block, chain, network, initialSyncComplete: false });

      const stored = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: block.hash });
      expect(stored!.feeData).to.deep.equal({ feeTotal: 0, mean: 0, median: 0, mode: 0 });
    });

    it('adds a first block when there is no previous block', async () => {
      const block = makeBlock(PREV_HASH, 4);

      await BitcoinBlockStorage.addBlock({ block, chain, network, initialSyncComplete: false, initialHeight: 7 });

      const stored = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: block.hash });
      expect(stored!.height).to.equal(7);
      expect(stored!.processed).to.equal(true);
    });

    it('finds the previous block itself when it is not the local tip', async () => {
      // a processed tip at height 0 means no reorg, while the previous block is a stored, unprocessed one
      await seedPrevBlock({ hash: 'ff'.repeat(32), height: 0 });
      await seedPrevBlock({ processed: false });
      const block = makeBlock(PREV_HASH, 13);

      await BitcoinBlockStorage.addBlock({ block, chain, network, initialSyncComplete: false });

      const stored = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: block.hash });
      expect(stored!.height).to.equal(PREV_HEIGHT + 1);
      const prev = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: PREV_HASH });
      expect(prev!.nextBlockHash).to.equal(block.hash);
    });

    it('chains two blocks and keeps the tip lookup working', async () => {
      await seedPrevBlock();
      const first = makeBlock(PREV_HASH, 5);
      const second = makeBlock(first.hash, 6);

      await BitcoinBlockStorage.addBlock({ block: first, chain, network, initialSyncComplete: false });
      await BitcoinBlockStorage.addBlock({ block: second, chain, network, initialSyncComplete: false });

      const firstDoc = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: first.hash });
      expect(firstDoc!.nextBlockHash).to.equal(second.hash);
      const tip = await BitcoinBlockStorage.getLocalTip({ chain, network });
      expect(tip.hash).to.equal(second.hash);
      expect(tip.height).to.equal(PREV_HEIGHT + 2);
    });
  });

  describe('processBlock without a prior tip lookup', () => {
    it('reads the previous block itself, sets height and links it', async () => {
      await seedPrevBlock();
      const block = makeBlock(PREV_HASH, 8, await feeTxs());

      await BitcoinBlockStorage.processBlock({ block, chain, network, initialSyncComplete: true });

      const prev = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: PREV_HASH });
      expect(prev!.nextBlockHash).to.equal(block.hash);
      const stored = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: block.hash });
      expect(stored!.height).to.equal(PREV_HEIGHT + 1);
      expect(stored!.processed).to.equal(true);
      expect(stored!.feeData!.feeTotal).to.equal(5000);
    });

    it('reprocessing a stored block keeps the previous link and clears its own', async () => {
      await seedPrevBlock();
      const block = makeBlock(PREV_HASH, 9);
      await BitcoinBlockStorage.addBlock({ block, chain, network, initialSyncComplete: false });
      const next = makeBlock(block.hash, 10);
      await BitcoinBlockStorage.addBlock({ block: next, chain, network, initialSyncComplete: false });

      await BitcoinBlockStorage.processBlock({ block, chain, network, initialSyncComplete: true });

      const prev = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: PREV_HASH });
      expect(prev!.nextBlockHash).to.equal(block.hash);
      const again = await BitcoinBlockStorage.collection.findOne({ chain, network, hash: block.hash });
      expect(again!.nextBlockHash).to.equal('');
      expect(again!.processed).to.equal(true);
    });
  });

  describe('getBlockOp', () => {
    it('reads the previous block when it is not given one', async () => {
      await seedPrevBlock();
      const block = makeBlock(PREV_HASH, 14);

      const op = await BitcoinBlockStorage.getBlockOp({ block, chain, network });

      expect(op.updateOne.update.$set.height).to.equal(PREV_HEIGHT + 1);
      expect(op.updateOne.update.$set.previousBlockHash).to.equal(PREV_HASH);
    });
  });

  describe('transactions written by the import', () => {
    it('stores fee and size per transaction and skips nothing', async () => {
      await seedPrevBlock();
      const txs = await feeTxs();
      const block = makeBlock(PREV_HASH, 11, txs);

      await BitcoinBlockStorage.addBlock({ block, chain, network, initialSyncComplete: false });

      const docs = await TransactionStorage.collection.find({ chain, network, blockHash: block.hash }).toArray();
      expect(docs.length).to.equal(5);
      const byTxid = new Map(docs.map(d => [d.txid, d]));
      expect(byTxid.get(block.transactions[0].hash)!.coinbase).to.equal(true);
      expect(txs.map(t => byTxid.get(t.hash)!.fee)).to.deep.equal([1000, 1000, 3000, 0]);
      expect(txs.every(t => byTxid.get(t.hash)!.size === t.toBuffer().length)).to.equal(true);
    });
  });
});
