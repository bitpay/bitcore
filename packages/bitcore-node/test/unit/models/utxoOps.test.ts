import { expect } from 'chai';
import sinon from 'sinon';
import { BitcoreLib } from '@bitpay-labs/crypto-wallet-core';
import { BitcoinBlockStorage } from '../../../src/models/block';
import { CoinStorage } from '../../../src/models/coin';
import { SpentHeightIndicators } from '../../../src/types/Coin';
import { MintOp, SpendOp, TransactionStorage, TxOp } from '../../../src/models/transaction';
import { WalletAddressStorage } from '../../../src/models/walletAddress';
import { sampleDefs, sampleTxs, parseTx, varint } from '../../helpers/rawTx';
import { unitAfterHelper, unitBeforeHelper } from '../../helpers/unit';

const HEIGHT = 100;
const BLOCK_TIME = new Date(1e12);

describe('UTXO op builders', function() {
  before(unitBeforeHelper);
  after(unitAfterHelper);

  const sandbox = sinon.createSandbox();
  // sinon 4 leaves an own `collection` property behind after restore, which would hide the model's getter in other test files
  const replaced = new Array<[any, PropertyDescriptor | undefined]>();
  const stubCollection = (model: any, collection: any) => {
    replaced.push([model, Object.getOwnPropertyDescriptor(model, 'collection')]);
    Object.defineProperty(model, 'collection', { get: () => collection, configurable: true });
  };
  afterEach(() => {
    sandbox.restore();
    for (const [model, descriptor] of replaced.splice(0).reverse()) {
      if (descriptor) {
        Object.defineProperty(model, 'collection', descriptor);
      } else {
        delete model.collection;
      }
    }
  });

  const collect = () => {
    const batches = new Array<any[]>();
    return { batches, stream: { push: (batch: any[] | null) => batch && batches.push(batch) } as any, ops: () => batches.flat() };
  };

  // stubs the two collections the op builders read: no wallets, and one 1000-sat coin per input
  const stubReads = (tx: any) => {
    stubCollection(WalletAddressStorage, {
      find: sandbox.stub().returnsThis(),
      project: sandbox.stub().returnsThis(),
      toArray: sandbox.stub().resolves([])
    });
    stubCollection(CoinStorage, {
      find: sandbox.stub().returnsThis(),
      project: sandbox.stub().returnsThis(),
      // read lazily: the tx has its hash only once the mint ops have been built
      toArray: async () => (tx.isCoinbase() ? [] : tx.inputs.map(() => ({ spentTxid: tx._hash, value: 1000, wallets: [] })))
    });
  };

  const build = async (tx: any, chain = 'BTC') => {
    stubReads(tx);
    const mint = collect();
    const spend = collect();
    const txOps = collect();
    const txs = [tx];
    await TransactionStorage.streamMintOps({ txs, height: HEIGHT, initialSyncComplete: false, chain, network: 'mainnet', mintStream: mint.stream });
    TransactionStorage.streamSpendOps({ txs, height: HEIGHT, chain, network: 'mainnet', spentStream: spend.stream });
    await TransactionStorage.streamTxOps({
      txs,
      height: HEIGHT,
      blockHash: 'blockhash',
      blockTime: BLOCK_TIME,
      blockTimeNormalized: BLOCK_TIME,
      initialSyncComplete: false,
      chain,
      network: 'mainnet',
      txStream: txOps.stream
    });
    return { mint: mint.ops() as MintOp[], spend: spend.ops() as SpendOp[], tx: txOps.ops() as TxOp[] };
  };

  const raws = sampleTxs();
  const defs = sampleDefs();
  const expected = {
    coinbase: {
      txid: 'b6f57deae35d35c94e8d4e08f5dd73587231a964e9950836107b99b022ac6e39',
      addresses: ['12ZEw5Hcv1hTb6YUQJ69y1V7uhcoDz92PH'],
      values: [5000000000],
      spends: [] as Array<[string, number, number]>,
      fee: 0
    },
    legacy: {
      txid: '568dbb6c10c99f6d8acf34a6bb8988755c6d181ede9760d64960b550a38cb087',
      addresses: [
        '147Us9aEq2PvBC5wobBJw1yEpQEbPKzssA',
        '36MjimMJHwQkrTKrKyw4KepHsd975kSGTs',
        '17YkUksStaCaLVKvSj8GM99TZ2faEvvMNu', // pay to public key
        'false', // OP_RETURN
        'false' // bare multisig
      ],
      values: [1000, 2000, 3000, 0, 4000],
      spends: [
        ['00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 1, 0xfffffffd],
        ['ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100', 300, 7]
      ] as Array<[string, number, number]>,
      fee: 2000 - 10000
    },
    segwit: {
      txid: 'a9faecfdd59029d08d167f74f06e2da31f66058990d7727655f18b49887fe207',
      addresses: [
        'bc1q3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygk8hyz5',
        'bc1qnxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvs8cp05q',
        'bc1p424242424242424242424242424242424242424242424242424q7mln4s'
      ],
      values: [9000, 8000, 7000],
      spends: [
        ['ab'.repeat(32), 0, 0xffffffff],
        ['cd'.repeat(32), 2, 0xfffffffe],
        ['ef'.repeat(32), 5, 0xffffffff]
      ] as Array<[string, number, number]>,
      fee: 3000 - 24000
    },
    unparseable: {
      txid: '9630d897a4d5b9129779d3fe8b4d4fd8073505d2536472565142d7ca9bec8916',
      addresses: ['', '', '12jrgxy72FRkN3nQoWLQfiV1u5TMxetsjq'],
      values: [11, 12, 13],
      spends: [['12'.repeat(32), 3, 0xffffffff]] as Array<[string, number, number]>,
      fee: 1000 - 36
    }
  };

  for (const name of Object.keys(expected) as Array<keyof typeof expected>) {
    describe(`${name} transaction`, () => {
      const exp = expected[name];

      it('should build the mint ops', async () => {
        const tx = parseTx(raws[name]);
        const { mint } = await build(tx);
        const outputs = tx.outputs;
        expect(mint.length).to.eq(exp.addresses.length);
        mint.forEach((op, index) => {
          expect(op.updateOne.filter).to.deep.eq({ mintTxid: exp.txid, mintIndex: index, chain: 'BTC', network: 'mainnet' });
          const $set = op.updateOne.update.$set;
          expect($set.address).to.eq(exp.addresses[index]);
          expect($set.value).to.eq(exp.values[index]);
          expect($set.mintHeight).to.eq(HEIGHT);
          expect($set.coinbase).to.eq(name === 'coinbase');
          expect($set.chain).to.eq('BTC');
          expect($set.network).to.eq('mainnet');
          // a script bitcore-lib cannot parse is stored as null; every other script is stored byte for byte
          const original = outputs[index]._scriptBuffer as Buffer;
          if (name === 'unparseable' && index < 2) {
            expect($set.script).to.eq(null);
          } else {
            expect(Buffer.from($set.script!).equals(original)).to.eq(true);
            // and they are the bytes the tx was built from, not only what bitcore-lib parsed
            expect(Buffer.from($set.script!).equals(defs[name].outputs[index].script)).to.eq(true);
          }
          expect(op.updateOne.update.$setOnInsert).to.deep.eq({ spentHeight: SpentHeightIndicators.unspent, wallets: [] });
          expect(op.updateOne.upsert).to.eq(true);
        });
      });

      it('should build the spend ops with the prevout txid in display order', async () => {
        const tx = parseTx(raws[name]);
        const { spend } = await build(tx);
        expect(spend.map(op => [op.updateOne.filter.mintTxid, op.updateOne.filter.mintIndex, (op.updateOne.update.$set as any).sequenceNumber])).to.deep.eq(exp.spends);
        for (const op of spend) {
          expect(op.updateOne.filter.spentHeight).to.deep.eq({ $lt: SpentHeightIndicators.minimum });
          expect(op.updateOne.update.$set.spentTxid).to.eq(exp.txid);
          expect(op.updateOne.update.$set.spentHeight).to.eq(HEIGHT);
        }
      });

      it('should build the tx op, with the serialized size, fee and counts', async () => {
        const tx = parseTx(raws[name]);
        const { tx: txOps } = await build(tx);
        expect(txOps.length).to.eq(1);
        expect(txOps[0].updateOne.filter).to.deep.eq({ txid: exp.txid, chain: 'BTC', network: 'mainnet' });
        expect(txOps[0].updateOne.update.$set).to.deep.eq({
          chain: 'BTC',
          network: 'mainnet',
          blockHeight: HEIGHT,
          blockHash: 'blockhash',
          blockTime: BLOCK_TIME,
          blockTimeNormalized: BLOCK_TIME,
          coinbase: name === 'coinbase',
          fee: exp.fee,
          size: raws[name].length, // the length of the bytes the tx was parsed from
          locktime: tx.nLockTime,
          inputCount: tx.inputs.length,
          outputCount: tx.outputs.length,
          value: tx.outputAmount,
          wallets: []
        });
      });
    });
  }

  describe('Bitcoin Cash txs', () => {
    // bitcore-lib-cash has no segwit, so the tx has no witness methods
    const { Transaction: BchTransaction } = require('@bitpay-labs/bitcore-lib-cash');
    const addresses = {
      coinbase: ['qqg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zye3kwllue'],
      legacy: [
        'qq3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygrg4dtdzf',
        'pqenxvenxvenxvenxvenxvenxvenxvenxvy0f6rt2u',
        'qpraruv098c4zcyefkk5nw782rhctaktjy0vnmnrtm',
        'false',
        'false'
      ],
      unparseable: ['', '', 'qqf3xycnzvf3xycnzvf3xycnzvf3xycnzv7tk5n7mt']
    };
    for (const name of ['coinbase', 'legacy', 'unparseable'] as const) {
      it(`should build the ops of a ${name} tx`, async () => {
        const tx = new BchTransaction(raws[name]);
        expect(tx.hasWitnesses).to.eq(undefined);
        const { mint, spend, tx: txOps } = await build(tx, 'BCH');
        expect(mint.map(op => op.updateOne.update.$set.address)).to.deep.eq(addresses[name]);
        expect(mint.map(op => op.updateOne.filter.mintTxid)).to.deep.eq(mint.map(() => expected[name].txid));
        mint.forEach((op, index) => {
          expect(op.updateOne.filter.chain).to.eq('BCH');
          const script = op.updateOne.update.$set.script;
          if (name === 'unparseable' && index < 2) {
            expect(script).to.eq(null);
          } else {
            expect(Buffer.from(script!).equals(defs[name].outputs[index].script)).to.eq(true);
          }
        });
        expect(spend.map(op => [op.updateOne.filter.mintTxid, op.updateOne.filter.mintIndex, (op.updateOne.update.$set as any).sequenceNumber])).to.deep.eq(expected[name].spends);
        expect(txOps[0].updateOne.filter.txid).to.eq(expected[name].txid);
        expect(txOps[0].updateOne.update.$set.size).to.eq(raws[name].length);
        expect(txOps[0].updateOne.update.$set.fee).to.eq(expected[name].fee);
      });
    }
  });

  describe('block op', () => {
    it('should set the block size to the serialized length', async () => {
      const txs = Object.values(raws);
      const header = Buffer.alloc(80);
      header.writeInt32LE(1, 0);
      header.writeUInt32LE(1700000000, 68);
      header.writeUInt32LE(0x1d00ffff, 72);
      const raw = Buffer.concat([header, varint(txs.length), ...txs]);
      const block = new BitcoreLib.Block(raw) as any;
      stubCollection(BitcoinBlockStorage, { findOne: sandbox.stub().resolves(null) });
      const op = await BitcoinBlockStorage.getBlockOp({ block, chain: 'BTC', network: 'mainnet', initialHeight: 5 });
      const $set = op.updateOne.update.$set;
      expect($set.size).to.eq(raw.length);
      expect($set.transactionCount).to.eq(txs.length);
      expect($set.height).to.eq(5);
      expect($set.reward).to.eq(5000000000);
      expect($set.hash).to.eq(block.hash);
    });
  });
  describe('repeated hashing and serialization', () => {
    const { Transaction, Script, Block } = BitcoreLib as any;

    it('should hash each tx once across the mint, spend and tx ops', async () => {
      const hashes = sandbox.spy(Transaction.prototype, '_getHash');
      for (const raw of Object.values(raws)) {
        hashes.resetHistory();
        await build(parseTx(raw));
        expect(hashes.callCount).to.eq(1);
      }
    });

    it('should keep a hash that is already set on the tx', async () => {
      // a sentinel that differs from the computed hash shows the cached value is used rather than recomputed
      const sentinel = 'f'.repeat(64);
      const tx = parseTx(raws.legacy);
      tx._hash = sentinel;
      const { mint, spend, tx: txOps } = await build(tx);
      expect(mint.every(op => op.updateOne.filter.mintTxid === sentinel)).to.eq(true);
      expect(spend.every(op => op.updateOne.update.$set.spentTxid === sentinel)).to.eq(true);
      expect(txOps[0].updateOne.filter.txid).to.eq(sentinel);
    });

    it('should not hash a tx that already has its hash', async () => {
      const tx = parseTx(raws.legacy);
      expect(tx.hash).to.eq(expected.legacy.txid);
      const hashes = sandbox.spy(Transaction.prototype, '_getHash');
      const { mint, spend, tx: txOps } = await build(tx);
      expect(hashes.callCount).to.eq(0);
      expect(mint[0].updateOne.filter.mintTxid).to.eq(expected.legacy.txid);
      expect(spend[0].updateOne.update.$set.spentTxid).to.eq(expected.legacy.txid);
      expect(txOps[0].updateOne.filter.txid).to.eq(expected.legacy.txid);
    });

    it('should read spent outpoints without building each input object or parsing its script', () => {
      const tx = parseTx(raws.legacy);
      tx._hash = expected.legacy.txid;
      const toObject = sandbox.spy(Transaction.Input.prototype, 'toObject');
      const fromBuffer = sandbox.spy(Script, 'fromBuffer');
      const spent = collect();
      TransactionStorage.streamSpendOps({ txs: [tx], height: HEIGHT, chain: 'BTC', network: 'mainnet', spentStream: spent.stream });
      expect(spent.ops().length).to.eq(2);
      expect(toObject.callCount).to.eq(0);
      expect(fromBuffer.callCount).to.eq(0);
    });

    it('should not serialize a tx to get its size', async () => {
      const tx = parseTx(raws.segwit);
      tx._hash = expected.segwit.txid;
      stubReads(tx);
      const toBuffer = sandbox.spy(Transaction.prototype, 'toBuffer');
      const txOps = collect();
      await TransactionStorage.streamTxOps({ txs: [tx], height: HEIGHT, initialSyncComplete: false, chain: 'BTC', network: 'mainnet', txStream: txOps.stream });
      expect(txOps.ops()[0].updateOne.update.$set.size).to.eq(raws.segwit.length);
      expect(toBuffer.callCount).to.eq(0);
    });

    it('should store the output script bytes as parsed rather than a re-serialized copy', async () => {
      const tx = parseTx(raws.legacy);
      const { mint } = await build(tx);
      mint.forEach((op, index) => {
        expect(op.updateOne.update.$set.script).to.equal(tx.outputs[index]._scriptBuffer);
      });
    });

    it('should not serialize a block to get its size', async () => {
      const header = Buffer.alloc(80);
      const txs = Object.values(raws);
      const raw = Buffer.concat([header, varint(txs.length), ...txs]);
      const block = new Block(raw);
      stubCollection(BitcoinBlockStorage, { findOne: sandbox.stub().resolves(null) });
      const toBuffer = sandbox.spy(Block.prototype, 'toBuffer');
      const op = await BitcoinBlockStorage.getBlockOp({ block, chain: 'BTC', network: 'mainnet' });
      expect(op.updateOne.update.$set.size).to.eq(raw.length);
      expect(toBuffer.callCount).to.eq(0);
    });
  });
});
