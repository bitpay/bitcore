export interface BitcoinAddress {
  toString: (stripCash: boolean) => string;
}
export interface BitcoinScript {
  toBuffer: () => Buffer;
  toHex: () => string;
  classify: () => string;
  chunks: Array<{ buf: Buffer }>;
  toAddress: (network: string) => BitcoinAddress;
}
export interface BitcoinInputObj {
  prevTxId: string;
  outputIndex: number;
  sequenceNumber: number;
}
export interface BitcoinInput {
  toObject: () => BitcoinInputObj;
  prevTxId: Buffer;
  outputIndex: number;
  sequenceNumber: number;
  _scriptBuffer: Buffer;
  getWitnesses?: () => Buffer[]; // not defined by chains without segwit
}
export interface BitcoinOutput {
  script: BitcoinScript;
  _scriptBuffer: Buffer;
  satoshis: number;
}
export interface BitcoinTransactionType {
  outputAmount: number;
  hash: string;
  _hash?: string;
  isCoinbase: () => boolean;
  hasWitnesses?: () => boolean; // not defined by chains without segwit
  outputs: BitcoinOutput[];
  inputs: BitcoinInput[];
  toBuffer: () => Buffer;
  nLockTime: number;
}
