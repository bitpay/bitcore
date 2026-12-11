import { Utils } from '@bitpay-labs/crypto-wallet-core';

export const toNum = function(val) {
  return typeof val === 'bigint' ? Number(val) : val;
};

export const toBI = function(val) {
  return (typeof val === 'bigint' || isNaN(val)) ? val : BigInt(val);
};

// The ESM JavaScript called this.toNum, and `this` is undefined at ESM module
// scope, so it always threw. Calling toNum directly makes it work; nothing in
// crypto-rpc or bitcore-node calls it.
export const objBItoNums = (obj) => {
  if (typeof obj === 'object') {
    return JSON.parse(JSON.stringify(obj, (key, value) => toNum(value)));
  }
  return toNum(obj);
};


// The BigInt helpers live in crypto-wallet-core. BI stays here so code that
// reads utils.BI from this package keeps working.
export const BI = Utils.BI;
