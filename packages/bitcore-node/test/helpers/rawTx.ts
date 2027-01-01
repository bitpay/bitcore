import { BitcoreLib } from '@bitpay-labs/crypto-wallet-core';

export interface RawInput {
  prevTxId: Buffer; // 32 bytes, display (big-endian) order
  vout: number;
  script: Buffer;
  sequence?: number;
}
export interface RawOutput {
  satoshis: number;
  script: Buffer;
}

export function varint(n: number): Buffer {
  if (n < 253) return Buffer.from([n]);
  if (n < 0x10000) {
    const b = Buffer.alloc(3);
    b[0] = 253;
    b.writeUInt16LE(n, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = 254;
  b.writeUInt32LE(n, 1);
  return b;
}

/**
 * Serializes a transaction from scratch, independent of bitcore-lib's writer.
 * `witnesses` has one entry (a list of stack items) per input; omit it for a legacy tx.
 */
export function rawTx(params: {
  inputs: RawInput[];
  outputs: RawOutput[];
  witnesses?: Buffer[][];
  version?: number;
  lockTime?: number;
}): Buffer {
  const { inputs, outputs, witnesses, version = 1, lockTime = 0 } = params;
  const parts: Buffer[] = [];
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  parts.push(u32(version));
  if (witnesses) parts.push(Buffer.from([0, 1]));
  parts.push(varint(inputs.length));
  for (const input of inputs) {
    parts.push(Buffer.from(input.prevTxId).reverse(), u32(input.vout), varint(input.script.length), input.script, u32(input.sequence ?? 0xffffffff));
  }
  parts.push(varint(outputs.length));
  for (const output of outputs) {
    const sats = Buffer.alloc(8);
    sats.writeBigUInt64LE(BigInt(output.satoshis));
    parts.push(sats, varint(output.script.length), output.script);
  }
  if (witnesses) {
    for (const items of witnesses) {
      parts.push(varint(items.length));
      for (const item of items) parts.push(varint(item.length), item);
    }
  }
  parts.push(u32(lockTime));
  return Buffer.concat(parts);
}

export function parseTx(raw: Buffer): any {
  return new BitcoreLib.Transaction(raw);
}

const hex = (s: string) => Buffer.from(s, 'hex');
const fill = (byte: number, n: number) => Buffer.alloc(n, byte);
const p2pkh = (h: Buffer) => Buffer.concat([hex('76a914'), h, hex('88ac')]);
const p2sh = (h: Buffer) => Buffer.concat([hex('a914'), h, hex('87')]);
const p2wpkh = (h: Buffer) => Buffer.concat([hex('0014'), h]);
const pubkey = (byte: number) => Buffer.concat([hex('02'), fill(byte, 32)]);

/** The inputs and outputs of a fixed set of transactions covering the script and serialization shapes the op builders see. */
export function sampleDefs() {
  const coinbase = ({
    inputs: [{ prevTxId: fill(0, 32), vout: 0xffffffff, script: hex('03a08601') }],
    outputs: [{ satoshis: 5000000000, script: p2pkh(fill(0x11, 20)) }]
  });
  const legacy = ({
    version: 2,
    lockTime: 650000,
    inputs: [
      { prevTxId: hex('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff'), vout: 1, script: Buffer.concat([hex('47'), fill(0x30, 71), hex('21'), pubkey(0x05)]), sequence: 0xfffffffd },
      { prevTxId: hex('ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100'), vout: 300, script: hex(''), sequence: 7 }
    ],
    outputs: [
      { satoshis: 1000, script: p2pkh(fill(0x22, 20)) },
      { satoshis: 2000, script: p2sh(fill(0x33, 20)) },
      { satoshis: 3000, script: Buffer.concat([hex('21'), pubkey(0x44), hex('ac')]) }, // pay to public key
      { satoshis: 0, script: hex('6a0b68656c6c6f20776f726c64') }, // OP_RETURN
      { satoshis: 4000, script: Buffer.concat([hex('51'), hex('21'), pubkey(0x55), hex('21'), pubkey(0x66), hex('52ae')]) } // bare multisig
    ]
  });
  const segwit = ({
    inputs: [
      { prevTxId: fill(0xab, 32), vout: 0, script: hex('') },
      { prevTxId: fill(0xcd, 32), vout: 2, script: hex(''), sequence: 0xfffffffe },
      { prevTxId: fill(0xef, 32), vout: 5, script: Buffer.concat([hex('16'), hex('0014'), fill(0x77, 20)]) }
    ],
    witnesses: [[fill(0x30, 72), pubkey(0x01)], [], [fill(0x31, 64), fill(0x32, 300)]],
    outputs: [
      { satoshis: 9000, script: p2wpkh(fill(0x88, 20)) },
      { satoshis: 8000, script: Buffer.concat([hex('0020'), fill(0x99, 32)]) },
      { satoshis: 7000, script: Buffer.concat([hex('5120'), fill(0xaa, 32)]) } // taproot
    ]
  });
  // output scripts that bitcore-lib cannot parse: a push opcode with no length byte(s)
  const unparseable = ({
    inputs: [{ prevTxId: fill(0x12, 32), vout: 3, script: hex('00') }],
    outputs: [
      { satoshis: 11, script: hex('4c') },
      { satoshis: 12, script: hex('4d01') },
      { satoshis: 13, script: p2pkh(fill(0x13, 20)) }
    ]
  });
  return { coinbase, legacy, segwit, unparseable };
}

type SampleName = 'coinbase' | 'legacy' | 'segwit' | 'unparseable';
type TxDef = Parameters<typeof rawTx>[0];

export function sampleTxs(): Record<SampleName, Buffer> {
  const defs = sampleDefs() as Record<SampleName, TxDef>;
  return Object.fromEntries(Object.entries(defs).map(([name, def]) => [name, rawTx(def)])) as Record<SampleName, Buffer>;
}
