import { BitcoinTransaction } from '../types/namespaces/Bitcoin';

// bytes taken by a CompactSize integer
function varintSize(n: number): number {
  if (n < 0xfd) return 1;
  if (n <= 0xffff) return 3;
  if (n <= 0xffffffff) return 5;
  return 9;
}

/**
 * The length of the serialized tx (witness data included), computed from the parsed fields.
 * Same value as `tx.toBuffer().length`, without building the buffer.
 */
export function getTxSize(tx: BitcoinTransaction): number {
  let size = 4 + varintSize(tx.inputs.length); // version, input count
  for (const input of tx.inputs) {
    const scriptLength = input._scriptBuffer.length;
    size += 32 + 4 + varintSize(scriptLength) + scriptLength + 4; // prevout txid, index, script, sequence
  }
  size += varintSize(tx.outputs.length);
  for (const output of tx.outputs) {
    const scriptLength = output._scriptBuffer.length;
    size += 8 + varintSize(scriptLength) + scriptLength; // value, script
  }
  size += 4; // locktime
  // chains without segwit (BCH) have no witness methods and never serialize witnesses
  if (tx.hasWitnesses?.()) {
    size += 2; // marker and flag
    for (const input of tx.inputs) {
      const items = input.getWitnesses!();
      size += varintSize(items.length);
      for (const item of items) {
        size += varintSize(item.length) + item.length;
      }
    }
  }
  return size;
}

/**
 * The length of the serialized block: header, tx count and every tx. Same value as `block.toBuffer().length`.
 * The header is serialized because its length varies by chain (merge-mined blocks carry the parent chain's proof).
 */
export function getBlockSize(block: { header: { toBuffer: () => Buffer }; transactions: Array<BitcoinTransaction> }): number {
  let size = block.header.toBuffer().length + varintSize(block.transactions.length);
  for (const tx of block.transactions) {
    size += getTxSize(tx);
  }
  return size;
}
