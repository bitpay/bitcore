import { Request, Response, Router } from 'express';
import logger from '../../logger';
import { ICoin } from '../../models/coin';
import { ITransaction, TransactionStorage } from '../../models/transaction';
import { ChainStateProvider } from '../../providers/chain-state';
import { StreamTransactionsParams } from '../../types/namespaces/ChainStateProvider';
import { logStreamFailure, respondWithError, streamJsonArray } from '../apiUtils';
import { CacheTimes, SetCache } from '../middleware';

const router = Router({ mergeParams: true });
const MAX_TRANSACTIONS_PER_REQUEST = 10_000;

function isBlockHeight(value: string) {
  return /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value));
}

function isValidPaginationCursor(paging: string | undefined, since: string) {
  if (paging === '_id') {
    return /^[0-9a-f]{24}$/i.test(since);
  }
  const field = TransactionStorage.allowedPaging.find(({ key }) => key === paging);
  switch (field?.type) {
    case 'number':
      return isBlockHeight(since);
    case 'date':
      return Number.isFinite(Date.parse(since));
    case 'string':
      return since.length > 0;
    default:
      // Storage ignores the cursor without a supported paging field.
      return true;
  }
}

router.get('/', async function(req: Request, res: Response) {
  try {
    let { chain, network } = req.params;
    const { blockHeight, blockHash, limit, since, direction, paging } = req.query;
    if (!chain || !network) {
      return res.status(400).send('Missing required param');
    }
    chain = chain.toUpperCase();
    network = network.toLowerCase();
    const isSolana = chain === 'SOL';
    if (blockHeight === undefined) {
      if (isSolana) {
        return res.status(400).send('Must provide blockHeight for Solana');
      }
      if (blockHash === undefined) {
        return res.status(400).send('Must provide blockHash or blockHeight');
      }
    }
    if (blockHash !== undefined && (typeof blockHash !== 'string' ||
        (!isSolana && !/^(?:0x)?[0-9a-f]{64}$/i.test(blockHash)))) {
      return res.status(400).send('Invalid blockHash');
    }
    let parsedBlockHeight: number | undefined;
    if (blockHeight !== undefined) {
      if (typeof blockHeight !== 'string' || !isBlockHeight(blockHeight)) {
        return res.status(400).send('Invalid blockHeight');
      }
      parsedBlockHeight = Number(blockHeight);
    }

    let boundedLimit: number | undefined;
    if (limit !== undefined) {
      if (typeof limit !== 'string' || !/^\d+$/.test(limit)) {
        return res.status(400).send('Invalid limit');
      }

      const parsedLimit = parseInt(limit, 10);
      if (!Number.isSafeInteger(parsedLimit) || parsedLimit === 0) {
        return res.status(400).send('Invalid limit');
      }

      boundedLimit = Math.min(parsedLimit, MAX_TRANSACTIONS_PER_REQUEST);
    }
    if ((since !== undefined && typeof since !== 'string') ||
        (direction !== undefined && typeof direction !== 'string') ||
        (paging !== undefined && typeof paging !== 'string')) {
      return res.status(400).send('Invalid pagination parameters');
    }
    // Solana selects the block by slot, even when a hash is supplied.
    const hasBlockHashFilter = !isSolana && blockHash !== undefined;
    // Storage merges pagination conditions into the query, so protect the selected block.
    if (since !== undefined && ((paging === 'blockHash' && hasBlockHashFilter) ||
        (paging === 'blockHeight' && blockHeight !== undefined))) {
      return res.status(400).send('Pagination must use a field other than the block filter');
    }
    if (since !== undefined && !isValidPaginationCursor(paging, since)) {
      return res.status(400).send('Invalid pagination cursor');
    }

    // Solana uses a smaller default because it fetches each transaction separately.
    const defaultLimit = isSolana ? undefined : MAX_TRANSACTIONS_PER_REQUEST;
    const payload: StreamTransactionsParams = {
      chain,
      network,
      args: { limit: boundedLimit ?? defaultLimit, since, direction, paging }
    };

    if (parsedBlockHeight !== undefined) {
      payload.args.blockHeight = parsedBlockHeight;
    }
    if (hasBlockHashFilter) {
      payload.args.blockHash = blockHash;
    }
    const stream = await ChainStateProvider.streamTransactions(payload);
    const result = await streamJsonArray(stream, req, res);
    if (!result.success) {
      logStreamFailure(result, 'streamTransactions');
    }
    return;
  } catch (err: any) {
    logger.error('Error streaming transactions: %o', err.stack || err.message || err);
    return respondWithError(res, err);
  }
});

router.get('/:txId', async (req: Request, res: Response) => {
  let { chain, network, txId } = req.params;
  if (typeof txId !== 'string' || !chain || !network) {
    return res.status(400).send('Missing required param');
  }
  txId = txId
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  chain = chain.toUpperCase();
  network = network.toLowerCase();
  try {
    const tx = await ChainStateProvider.getTransaction({ chain, network, txId });
    if (!tx) {
      return res.status(404).send(`The requested txid ${txId} could not be found.`);
    } else {
      const tip = await ChainStateProvider.getLocalTip({ chain, network });
      if (tx && tip && tx.blockHeight > -1 && tip.height - tx.blockHeight > 100) {
        SetCache(res, CacheTimes.Month);
      }
      return res.send(tx);
    }
  } catch (err: any) {
    logger.error('Error getting transaction: %o', err.stack || err.message || err);
    return respondWithError(res, err);
  }
});

// Get transaction with input and outputs, assigned to key coins
router.get('/:txId/populated', async (req: Request, res: Response) => {
  res.set('X-Content-Type-Options', 'nosniff');
  const { chain, network, txId } = req.params;
  const txid = txId;
  if (typeof txid !== 'string' || !chain || !network) {
    return res.status(400).type('text/plain').send('Missing required param');
  }

  try {
    const [tx, coins, tip] = await Promise.all([
      ChainStateProvider.getTransaction({ chain, network, txId }) as Promise<ITransaction & { blockHeight: number; coins?: Array<ICoin> }>,
      ChainStateProvider.getCoinsForTx({ chain, network, txid }) as any, // must cast as any so tx.coins can be set to coins
      ChainStateProvider.getLocalTip({ chain, network }) as any
    ]);

    if (!tx) {
      return res.status(404).type('text/plain').send('Transaction not found');
    }
    if (!coins) {
      return res.status(404).type('text/plain').send('Transaction coins not found');
    }
    if (tip && tx.blockHeight > 0 && tip.height - tx.blockHeight > 100) {
      SetCache(res, CacheTimes.Month);
    }

    tx.coins = coins;
    return res.send(tx);
  } catch (err: any) {
    logger.error('Error getting populated transaction: %o', err?.stack || err?.message || err);
    return respondWithError(res, err, 'Internal server error');
  }
});

router.get('/:txId/authhead', async (req: Request, res: Response) => {
  res.set('X-Content-Type-Options', 'nosniff');
  let { chain, network } = req.params;
  const { txId } = req.params;

  if (typeof txId !== 'string' || !chain || !network) {
    return res.status(400).type('text/plain').send('Missing required param');
  }
  chain = chain.toUpperCase();
  network = network.toLowerCase();
  try {
    const authhead = await ChainStateProvider.getAuthhead({ chain, network, txId });
    if (!authhead) {
      return res.status(404).type('text/plain').send('Authhead not found');
    }
    return res.send(authhead);
  } catch (err: any) {
    logger.error('Error getting transaction authhead: %o', err?.stack || err?.message || err);
    return respondWithError(res, err, 'Internal server error');
  }
});

router.get('/:txid/coins', (req: Request, res: Response, next) => {
  let { chain, network } = req.params;
  const { txid } = req.params;
  if (typeof txid !== 'string' || typeof chain !== 'string' || typeof network !== 'string') {
    res.status(400).send('Missing required param');
  } else {
    chain = chain.toUpperCase();
    network = network.toLowerCase();
    ChainStateProvider.getCoinsForTx({ chain, network, txid })
      .then(coins => {
        res.setHeader('Content-Type', 'application/json');
        return res.status(200).send(JSON.stringify(coins));
      })
      .catch(next);
  }
});

router.post('/send', async function(req: Request, res: Response) {
  let { chain, network } = req.params;
  const { rawTx } = req.body;
  try {
    if (typeof rawTx !== 'string' && !Array.isArray(rawTx)) {
      return res.status(400).send('Invalid rawTx');
    }
    if (Array.isArray(rawTx) && !rawTx.every(tx => typeof tx === 'string')) {
      return res.status(400).send('Invalid array of rawTx');
    }
    chain = chain.toUpperCase();
    network = network.toLowerCase();
    const txid = await ChainStateProvider.broadcastTransaction({
      chain,
      network,
      rawTx
    });
    return res.send({ txid });
  } catch (err: any) {
    logger.error('Broadcast error: %o %o %o %o', chain, network, rawTx, err.stack || err.message || err);
    return respondWithError(res, err);
  }
});

export const txRoute = {
  router,
  path: '/tx'
};
