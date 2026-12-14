import { Utils } from '@bitpay-labs/crypto-wallet-core';
import express, { Request, Response } from 'express';
import { LRUCache } from 'lru-cache';
import config from '../../config';
import logger from '../../logger';
import { ChainStateProvider } from '../../providers/chain-state';
import { CacheTimes } from '../middleware';
import { CacheMiddleware } from '../middleware';
import type { IUtxoNetworkConfig } from '../../types/Config';
import type { FeeMode } from '../../types/namespaces/ChainStateProvider';

const router = express.Router({ mergeParams: true });
const feeCache = new LRUCache<string, { fee: { feerate: number; blocks: number }; date: number }>({ max: 6000 });
// Only Solana uses the signature count; its MAX_SIGNATURES_PER_PACKET is 12.
// https://solana.com/developers/docs/core/constants-reference#transactions
const MAX_SOL_SIGNATURES = 12;

const feeModes = {
  BTC: ['CONSERVATIVE', 'ECONOMICAL'],
  LTC: ['CONSERVATIVE', 'ECONOMICAL']
};

router.get('/:target', CacheMiddleware(CacheTimes.Second), async (req: Request, res: Response) => {
  try {
    let { chain, network } = req.params;
    const { target } = req.params;
    let { txType } = req.query as Record<string, string | undefined>;
    const { mode: requestedMode, signatures } = req.query;

    if (requestedMode !== undefined && typeof requestedMode !== 'string') {
      return res.status(400).send('invalid mode specified');
    }
    if (txType && !['0', '2'].includes(txType)) {
      return res.status(400).send('invalid txType specified');
    } else if (txType && (txType !== '2' || !Utils.isEvmChain(chain))) {
      txType = undefined; // Unset to prevent cache duplication. Only txType=2 should be cached
    }
    if (signatures !== undefined && typeof signatures !== 'string') {
      return res.status(400).send('invalid signatures specified');
    }

    if (!chain || !network) {
      return res.status(400).send('Missing required param');
    }

    chain = chain.toUpperCase();
    network = network.toLowerCase();
    let mode = requestedMode?.toUpperCase() as FeeMode | undefined;
    let numSignatures = 1;
    if (chain === 'SOL' && signatures) {
      numSignatures = Number(signatures);
      if (!Number.isInteger(numSignatures) || numSignatures < 1 || numSignatures > MAX_SOL_SIGNATURES) {
        return res.status(400).send('invalid signatures specified');
      }
    }
    const targetNum = Number(target);
    if (!target.trim() || !Number.isInteger(targetNum) || targetNum < 0 || targetNum > 100) {
      return res.status(400).send('invalid target specified');
    }
    if (!mode) {
      mode = (config.chains[chain]?.[network] as IUtxoNetworkConfig)?.defaultFeeMode;
    } else if (!feeModes[chain]) {
      mode = undefined;
    } else if (!feeModes[chain]?.includes(mode)) {
      return res.status(400).send('invalid mode specified');
    }

    let feeCacheKey = `${chain}:${network}:${targetNum}`;
    feeCacheKey += `${mode ? ':' + mode : ''}`;
    feeCacheKey += `${txType ? ':type' + txType : ''}`;
    feeCacheKey += `:${numSignatures}`;
    const cachedFee = feeCache.get(feeCacheKey);
    if (cachedFee && cachedFee.date > Date.now() - 10 * 1000) {
      return res.json(cachedFee.fee);
    }
    const fee = await ChainStateProvider.getFee({ chain, network, target: targetNum, mode, txType, signatures: numSignatures });
    if (!fee) {
      return res.status(404).send('not available right now');
    }
    // As of v0.21.2.2, Litecoin Core has a bug where it returns a fee rate of 0.00000999 which is below the min relay fee (0.00001).
    // TODO: remove this if statement once https://github.com/litecoin-project/litecoin/issues/908 is fixed.
    if (chain === 'LTC' && fee.feerate && fee.feerate < 0.00001) {
      fee.feerate = 0.00001;
    }
    feeCache.set(feeCacheKey, { fee, date: Date.now() });
    return res.json(fee);
  } catch (err: any) {
    logger.error('Fee Error: %o', err?.stack || err?.message || err || '(unknown)');
    return res.status(500).send('Error getting fee from RPC');
  }
});

export const feeRoute = {
  router,
  path: '/fee'
};
