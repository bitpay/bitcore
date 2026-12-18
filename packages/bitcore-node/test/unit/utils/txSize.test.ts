import { expect } from 'chai';
import { BitcoreLib } from '@bitpay-labs/crypto-wallet-core';
import { getBlockSize, getTxSize } from '../../../src/utils/txSize';
import { RawInput, RawOutput, parseTx, rawTx, sampleTxs, varint } from '../../helpers/rawTx';

describe('getTxSize / getBlockSize', () => {
  const input = (script: Buffer): RawInput => ({ prevTxId: Buffer.alloc(32, 1), vout: 0, script });
  const output = (script: Buffer): RawOutput => ({ satoshis: 1, script });
  const inputs = (n: number, script = Buffer.alloc(0)) => Array.from({ length: n }, () => input(script));
  const outputs = (n: number, script = Buffer.alloc(0)) => Array.from({ length: n }, () => output(script));

  // the size must equal both the length of the bytes the tx was parsed from and what bitcore-lib re-serializes
  const check = (raw: Buffer) => {
    const tx = parseTx(raw);
    expect(getTxSize(tx)).to.eq(raw.length);
    expect(getTxSize(tx)).to.eq(tx.toBuffer().length);
  };

  it('should match the serialized length of the sample txs', () => {
    for (const raw of Object.values(sampleTxs())) {
      check(raw);
    }
  });

  it('should match across input and output count boundaries', () => {
    for (const n of [1, 252, 253, 254, 300]) {
      check(rawTx({ inputs: inputs(n), outputs: outputs(1) }));
      check(rawTx({ inputs: inputs(1), outputs: outputs(n) }));
    }
    check(rawTx({ inputs: inputs(1), outputs: outputs(65535) }));
    check(rawTx({ inputs: inputs(1), outputs: outputs(65536) }));
  });

  it('should match across script length boundaries', () => {
    for (const n of [0, 1, 75, 76, 252, 253, 255, 256, 65535, 65536]) {
      const script = Buffer.alloc(n, 0x51);
      check(rawTx({ inputs: [input(script)], outputs: [output(script)] }));
    }
  });

  it('should match across witness item count and length boundaries', () => {
    for (const n of [1, 252, 253, 300]) {
      check(rawTx({ inputs: inputs(2), outputs: outputs(1), witnesses: [Array.from({ length: n }, () => Buffer.alloc(3, 7)), []] }));
    }
    for (const n of [0, 1, 252, 253, 65535, 65536]) {
      check(rawTx({ inputs: inputs(1), outputs: outputs(1), witnesses: [[Buffer.alloc(n, 9)]] }));
    }
  });

  it('should leave out the witness marker and data for a tx without any witness items', () => {
    const raw = rawTx({ inputs: inputs(2), outputs: outputs(1), witnesses: [[], []] });
    const tx = parseTx(raw);
    expect(tx.hasWitnesses()).to.eq(false);
    expect(getTxSize(tx)).to.eq(tx.toBuffer().length);
    expect(getTxSize(tx)).to.be.lessThan(raw.length); // no marker and flag, no empty item counts
  });

  it('should size a CompactSize count at the 4 byte and 8 byte boundary', () => {
    // a tx cannot hold this many inputs; only the count matters to the size
    const withInputCount = (length: number) => ({ inputs: { length, *[Symbol.iterator]() {} }, outputs: [], hasWitnesses: () => false } as any);
    expect(getTxSize(withInputCount(0xffffffff))).to.eq(4 + 5 + 1 + 4);
    expect(getTxSize(withInputCount(0x100000000))).to.eq(4 + 9 + 1 + 4);
  });

  it('should match the serialized length of a block', () => {
    const header = Buffer.alloc(80, 3);
    for (const count of [1, 252, 253, 300]) {
      const txs = Array.from({ length: count }, (_, i) => rawTx({ version: i + 1, inputs: inputs(1), outputs: outputs(1) }));
      const raw = Buffer.concat([header, varint(count), ...txs]);
      const block = new BitcoreLib.Block(raw) as any;
      expect(getBlockSize(block)).to.eq(raw.length);
      expect(getBlockSize(block)).to.eq(block.toBuffer().length);
    }
    const mixed = Buffer.concat([header, varint(4), ...Object.values(sampleTxs())]);
    expect(getBlockSize(new BitcoreLib.Block(mixed) as any)).to.eq(mixed.length);
  });
  describe('other chains', () => {
    const header = (version: number) => {
      const h = Buffer.alloc(80, 3);
      h.writeInt32LE(version, 0);
      return h;
    };
    const libs = {
      BCH: require('@bitpay-labs/bitcore-lib-cash'), // no segwit: transactions have no witness methods
      LTC: require('@bitpay-labs/bitcore-lib-ltc'),
      DOGE: require('@bitpay-labs/bitcore-lib-doge')
    };
    const samples = sampleTxs();

    for (const [chain, lib] of Object.entries(libs) as Array<[string, any]>) {
      const names = (chain === 'BCH' ? ['coinbase', 'legacy', 'unparseable'] : Object.keys(samples)) as Array<keyof typeof samples>;

      it(`should match the serialized length of ${chain} txs`, () => {
        for (const name of names) {
          const tx = new lib.Transaction(samples[name]);
          expect(getTxSize(tx)).to.eq(samples[name].length);
          expect(getTxSize(tx)).to.eq(tx.toBuffer().length);
        }
      });

      it(`should match the serialized length of a ${chain} block`, () => {
        const raw = Buffer.concat([header(1), varint(names.length), ...names.map(name => samples[name])]);
        const block = new lib.Block(raw);
        expect(getBlockSize(block)).to.eq(raw.length);
        expect(getBlockSize(block)).to.eq(block.toBuffer().length);
      });
    }

    it('should include the merge-mining proof in the size of a DOGE block header', () => {
      const emptyBranch = Buffer.concat([varint(0), Buffer.alloc(4)]); // no hashes, side mask 0
      const auxpow = Buffer.concat([samples.coinbase, Buffer.alloc(32, 9), emptyBranch, emptyBranch, header(1)]);
      // version 0x00620103: the 0x100 bit marks the header as merge-mined
      const raw = Buffer.concat([header(0x00620103), auxpow, varint(2), samples.coinbase, samples.legacy]);
      const block = new libs.DOGE.Block(raw);
      expect(block.header.isAuxPow()).to.eq(true);
      expect(block.toBuffer().length).to.eq(raw.length);
      expect(raw.length).to.be.greaterThan(80 + 1 + samples.coinbase.length + samples.legacy.length);
      expect(getBlockSize(block)).to.eq(raw.length);
    });
  });
});
