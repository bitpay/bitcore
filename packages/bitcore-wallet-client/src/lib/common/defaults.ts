'use strict';

export const Defaults = {
  DEFAULT_FEE_PER_KB: 10000,
  MIN_FEE_PER_KB: 0,
  MAX_FEE_PER_KB: 1000000,
  MAX_TX_FEE(chain) {
    switch (chain) {
      case 'btc':
        return 0.5e8;
      case 'doge':
        return 400e8;
      default:
        return 1e8;
    }
  },
  DEFAULT_PRIORITY_PERCENTILE: 60, // 50th-60th percentile is standard
  TSS_KEYGEN_SCHEME_VERSION: 1,
  TSS_SIGGEN_SCHEME_VERSION: 1,
};
