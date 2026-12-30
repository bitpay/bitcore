
import { Transform } from 'stream';
import { Validation } from '@bitpay-labs/crypto-wallet-core';
import { LRUCache } from 'lru-cache';
import { LoggifyClass } from '../../../decorators/Loggify';
import logger from '../../../logger';
import { BitcoinBlockStorage, type IBtcBlock } from '../../../models/block';
import { CacheStorage } from '../../../models/cache';
import { CoinStorage, type ICoin } from '../../../models/coin';
import { StateStorage } from '../../../models/state';
import { type IBtcTransaction, type ITransaction, TransactionStorage } from '../../../models/transaction';
import { type IWallet, WalletStorage } from '../../../models/wallet';
import { type IWalletAddress, WalletAddressStorage } from '../../../models/walletAddress';
import { RPC } from '../../../rpc';
import { apiReadOptions } from '../../../services/apiReadPreference';
import { Config } from '../../../services/config';
import { Event } from '../../../services/event';
import { Storage } from '../../../services/storage';
import { type CoinJSON, SpentHeightIndicators } from '../../../types/Coin';
import { disposeOnce, normalizeChainNetwork } from '../../../utils';
import { StringifyJsonStream } from '../../../utils/jsonStream';
import { ListTransactionsStream } from './transforms';
import type { MongoBound } from '../../../models/base';
import type { IBlock } from '../../../types/Block';
import type { IUtxoNetworkConfig } from '../../../types/Config';
import type { TransactionJSON } from '../../../types/Transaction';
import type { StreamBlocksParams } from '../../../types/namespaces/ChainStateProvider';
import type { GetBlockBeforeTimeParams, StreamTransactionParams, WalletBalanceType } from '../../../types/namespaces/ChainStateProvider';
import type {
  BroadcastTransactionParams,
  CreateWalletParams,
  DailyTransactionsParams,
  GetBalanceForAddressParams,
  GetBlockParams,
  GetEstimateSmartFeeParams,
  GetWalletBalanceAtTimeParams,
  GetWalletBalanceParams,
  GetWalletParams,
  IChainStateService,
  StreamAddressUtxosParams,
  StreamTransactionsParams,
  StreamWalletAddressesParams,
  StreamWalletMissingAddressesParams,
  StreamWalletTransactionsParams,
  StreamWalletUtxosParams,
  UpdateWalletParams,
  WalletCheckParams
} from '../../../types/namespaces/ChainStateProvider';
import type { Cursor, ObjectId } from 'mongodb';

@LoggifyClass
export class InternalStateProvider implements IChainStateService {
  chain: string;
  blockAtTimeCache: { [key: string]: LRUCache<string, IBlock> };

  constructor(chain: string, private WalletStreamTransform: new (wallet: IWallet) => Transform = ListTransactionsStream) {
    this.chain = chain;
    this.chain = this.chain.toUpperCase();
    this.blockAtTimeCache = {};
  }

  getRPC(chain: string, network: string) {
    const RPC_PEER = (Config.chainConfig({ chain, network }) as IUtxoNetworkConfig).rpc;
    if (!RPC_PEER) {
      throw new Error(`RPC not configured for ${chain} ${network}`);
    }
    const { username, password, host, port, protocol } = RPC_PEER;
    return new RPC(username, password, host, port, protocol);
  }

  private getAddressQuery(params: StreamAddressUtxosParams) {
    const { chain, network, address, args } = params;
    if (typeof address !== 'string' || !chain || !network) {
      throw new Error('Missing required param');
    }
    const query = { chain, network: network.toLowerCase(), address } as any;
    if (args.unspent) {
      query.spentHeight = { $lt: SpentHeightIndicators.minimum };
    }
    if (args.excludeConflicting) {
      query.mintHeight = { $gt: SpentHeightIndicators.conflicting };
    }
    return query;
  }

  async streamAddressTransactions(params: StreamAddressUtxosParams) {
    const { args } = params;
    const { limit, since } = args;
    const query = this.getAddressQuery(params);
    const options = { limit, since, paging: '_id' as const };
    // unspent listings feed coin selection, where a coin already spent on the primary breaks the new tx
    const readOptions = args.unspent ? {} : apiReadOptions();
    if (readOptions.readPreference) {
      const listing = Storage.apiStreamingFind(CoinStorage, query, { ...options, ...readOptions }) as unknown as Cursor;
      if (await listing.hasNext()) {
        return listing;
      }
      // an address funded moments ago reads as empty on a lagging secondary, and BWS ends its address
      // discovery after a run of empty addresses: confirm an empty listing on the connection default
      await listing.close();
    }
    return Storage.apiStreamingFind(CoinStorage, query, options);
  }

  async getBalanceForAddress(params: GetBalanceForAddressParams): Promise<WalletBalanceType> {
    const { chain, network, address } = params;
    const query = {
      chain,
      network,
      address,
      spentHeight: { $lt: SpentHeightIndicators.minimum },
      mintHeight: { $gt: SpentHeightIndicators.conflicting }
    };
    const balance = await CoinStorage.getBalance({ query }, apiReadOptions());
    return balance;
  }

  async streamBlocks(params: StreamBlocksParams) {
    const { query, options } = this.getBlocksQuery(params);
    return Storage.apiStreamingFind(BitcoinBlockStorage, query, options);
  }

  async getBlocks(params: GetBlockParams): Promise<Array<IBlock>> {
    const { query, options } = this.getBlocksQuery(params);
    let cursor = BitcoinBlockStorage.collection.find(query, options).addCursorFlag('noCursorTimeout', true);
    if (options.sort) {
      cursor = cursor.sort(options.sort);
    }
    const blocks = await cursor.toArray();
    const tip = await this.getLocalTip(params);
    const tipHeight = tip ? tip.height : 0;
    const blockTransform = (b: IBtcBlock) => {
      let confirmations = 0;
      if (b.height > -1) {
        confirmations = tipHeight - b.height + 1;
      }
      const convertedBlock = BitcoinBlockStorage._apiTransform(b, { object: true }) as IBtcBlock;
      return { ...convertedBlock, confirmations };
    };
    return blocks.map(blockTransform);
  }

  protected getBlocksQuery(params: GetBlockParams | StreamBlocksParams) {
    const { chain, network, sinceBlock, blockId, args = {} } = params;
    const { startDate, endDate, date, since, direction, paging } = args;
    const { limit = 10, sort = { height: -1 } } = args;
    const options = { limit, sort, since, direction, paging };
    if (!chain || !network) {
      throw new Error('Missing required param');
    }
    const query: any = {
      chain,
      network: network.toLowerCase(),
      processed: true
    };
    if (blockId) {
      if (blockId.length >= 64) {
        query.hash = blockId;
      } else {
        const height = parseInt(blockId, 10);
        if (Number.isNaN(height) || height.toString(10) !== blockId) {
          throw new Error('invalid block id provided');
        }
        query.height = height;
      }
    }
    if (sinceBlock) {
      const height = Number(sinceBlock);
      if (Number.isNaN(height) || height.toString(10) !== sinceBlock) {
        throw new Error('invalid block id provided');
      }
      query.height = { $gt: height };
    }
    if (startDate) {
      query.time = { $gt: new Date(startDate) };
    }
    if (endDate) {
      query.time = Object.assign({}, query.time, { $lt: new Date(endDate) });
    }
    if (date) {
      const firstDate = new Date(date);
      const nextDate = new Date(date);
      nextDate.setDate(nextDate.getDate() + 1);
      query.time = { $gt: firstDate, $lt: nextDate };
    }
    return { query, options };
  }

  async getBlock(params: GetBlockParams) {
    const blocks = await this.getBlocks(params);
    return blocks[0];
  }

  async getBlockBeforeTime(params: GetBlockBeforeTimeParams): Promise<IBlock|null> {
    const { chain, network, time } = params;
    const date = new Date(time || Date.now());
    const chainNetwork = normalizeChainNetwork(chain, network);
    if (!this.blockAtTimeCache[chainNetwork]) {
      this.blockAtTimeCache[chainNetwork] = new LRUCache<string, IBlock>({ max: 1000 });
    }
    const cachedBlock = this.blockAtTimeCache[chainNetwork].get(date.toISOString());
    if (cachedBlock !== undefined) {
      return cachedBlock;
    }
    const [block] = await BitcoinBlockStorage.collection
      .find({
        chain,
        network,
        timeNormalized: { $lte: date }
      })
      .limit(1)
      .sort({ timeNormalized: -1 })
      .toArray();
    this.blockAtTimeCache[chainNetwork].set(date.toISOString(), block || null);
    return block || null;
  }

  async streamTransactions(params: StreamTransactionsParams) {
    const { chain, network, args } = params;
    const { blockHash, blockHeight } = args;
    if (!chain || !network) {
      throw new Error('Missing chain or network');
    }
    const query: any = {
      chain,
      network: network.toLowerCase()
    };
    if (blockHeight !== undefined) {
      query.blockHeight = Number(blockHeight);
    }
    if (blockHash !== undefined) {
      query.blockHash = blockHash;
    }
    const tip = await this.getLocalTip(params);
    const tipHeight = tip ? tip.height : 0;
    return Storage.apiStreamingFind(TransactionStorage, query, args, t => {
      let confirmations = 0;
      if (t.blockHeight !== undefined && t.blockHeight >= 0) {
        confirmations = tipHeight - t.blockHeight + 1;
      }
      const convertedTx = TransactionStorage._apiTransform(t, { object: true }) as Partial<ITransaction>;
      return JSON.stringify({ ...convertedTx, confirmations });
    });
  }

  async getTransaction(params: StreamTransactionParams) {
    let { network } = params;
    const { chain, txId } = params;
    if (typeof txId !== 'string' || !chain || !network) {
      throw new Error('Missing required param');
    }
    network = network.toLowerCase();
    const query = { chain, network, txid: txId };
    const tip = await this.getLocalTip(params);
    const tipHeight = tip ? tip.height : 0;
    const found = await TransactionStorage.collection.findOne(query);
    if (found) {
      let confirmations = 0;
      if (found.blockHeight != null && found.blockHeight >= 0) {
        confirmations = tipHeight - found.blockHeight + 1;
      }
      const convertedTx = TransactionStorage._apiTransform(found, { object: true }) as TransactionJSON;
      return { ...convertedTx, confirmations } as any;
    } else {
      return undefined;
    }
  }

  async getAuthhead(params: StreamTransactionParams) {
    const { chain, network, txId } = params;
    if (typeof txId !== 'string') {
      throw new Error('Missing required param');
    }
    const found = (await CoinStorage.resolveAuthhead(txId, chain, network))[0];
    if (found) {
      const transformedCoins = found.identityOutputs.map<CoinJSON>(output =>
        CoinStorage._apiTransform(output, { object: true })
      );
      return {
        chain: found.chain,
        network: found.network,
        authbase: found.authbase,
        identityOutputs: transformedCoins
      };
    } else {
      return undefined;
    }
  }

  async createWallet(params: CreateWalletParams) {
    const { chain, network, name, pubKey, path, singleAddress } = params;
    if (typeof name !== 'string' || !network) {
      throw new Error('Missing required param');
    }
    const state = await StateStorage.collection.findOne({});
    const initialSyncComplete =
      state && state.initialSyncComplete && state.initialSyncComplete.includes(`${chain}:${network}`);
    const walletConfig = Config.for('api').wallets;
    const canCreate = walletConfig && walletConfig.allowCreationBeforeCompleteSync;
    const isP2P = this.isP2p({ chain, network });
    if (isP2P && !initialSyncComplete && !canCreate) {
      throw new Error('Wallet creation not permitted before intitial sync is complete');
    }
    const wallet: IWallet = {
      chain,
      network,
      name,
      pubKey,
      path,
      singleAddress
    };
    await WalletStorage.collection.insertOne(wallet);
    return wallet;
  }

  async getWallet(params: GetWalletParams) {
    const { chain, pubKey } = params;
    return WalletStorage.collection.findOne({ chain, pubKey });
  }

  streamWalletAddresses(params: StreamWalletAddressesParams) {
    const { chain, network, walletId } = params;
    const query = { chain, network, wallet: walletId };
    return Storage.apiStreamingFind(WalletAddressStorage, query, {});
  }

  async walletCheck(params: WalletCheckParams) {
    const { chain, network, wallet } = params;
    return new Promise(resolve => {
      const addressStream = WalletAddressStorage.collection.find({ chain, network, wallet }).project({ address: 1 });
      let sum = 0;
      let lastAddress;
      addressStream.on('data', (walletAddress: IWalletAddress) => {
        if (walletAddress.address) {
          lastAddress = walletAddress.address;
          const addressSum = Buffer.from(walletAddress.address).reduce(
            (tot, cur) => (tot + cur) % Number.MAX_SAFE_INTEGER
          );
          sum = (sum + addressSum) % Number.MAX_SAFE_INTEGER;
        }
      });
      addressStream.on('end', () => {
        resolve({ lastAddress, sum });
      });
    });
  }

  isP2p({ chain, network }) {
    return Config.chainConfig({ chain, network })?.chainSource !== 'p2p';
  }

  async streamMissingWalletAddresses(params: StreamWalletMissingAddressesParams) {
    const { chain, network, pubKey, res } = params;
    const wallet = await WalletStorage.collection.findOne({ pubKey });
    const walletId = wallet!._id!;
    // 'wallets.0' matches the wallets index's partial filter; without it the planner can't use that index
    const query = {
      chain,
      network,
      wallets: walletId,
      'wallets.0': { $exists: true },
      spentHeight: { $gte: SpentHeightIndicators.minimum }
    };
    const cursor = CoinStorage.collection.find(query).addCursorFlag('noCursorTimeout', true);
    // close() resolves a promise; disposeOnce keeps it observed and single-shot
    const closeCursor = disposeOnce(
      async () => { await cursor.close(); },
      err => logger.warn(`Failed to close ${this.chain} missing wallet addresses cursor: %o`, err)
    );
    // stop the server-side scan if the client goes away before it finishes
    res.on('close', closeCursor);
    // close already fired if the client left while the wallet was being looked up
    if (res.destroyed) {
      closeCursor();
    }
    const seen = {};
    const stringifyWallets = (wallets: Array<ObjectId>) => wallets.map(w => w.toHexString());
    const allMissingAddresses = new Array<string>();
    let totalMissingValue = 0;
    const missingStream = cursor.pipe(
      new Transform({
        objectMode: true,
        async transform(spentCoin: MongoBound<ICoin>, _, next) {
          // coins buffered before the cursor closed would still each start a lookup
          if (res.destroyed) {
            return next();
          }
          if (!seen[spentCoin.spentTxid]) {
            seen[spentCoin.spentTxid] = true;
            // find coins that were spent with my coins
            const spends = await CoinStorage.collection
              .find({ chain, network, spentTxid: spentCoin.spentTxid })
              .addCursorFlag('noCursorTimeout', true)
              .toArray();
            const missing = spends
              .filter(coin => !stringifyWallets(coin.wallets).includes(walletId.toHexString()))
              .map(coin => {
                const { _id, wallets, address, value } = coin;
                totalMissingValue += value;
                allMissingAddresses.push(address);
                return { _id, wallets, address, value, expected: walletId.toHexString() };
              });
            if (missing.length > 0) {
              return next(undefined, { txid: spentCoin.spentTxid, missing });
            }
          }
          return next();
        },
        flush(done) {
          done(null, { allMissingAddresses, totalMissingValue });
        }
      })
    );
    missingStream.pipe(new StringifyJsonStream()).pipe(res);
  }

  async updateWallet(params: UpdateWalletParams) {
    const { wallet, addresses, reprocess = false } = params;
    await WalletAddressStorage.updateCoins({ wallet, addresses, opts: { reprocess } });
  }

  async streamWalletTransactions(params: StreamWalletTransactionsParams) {
    const { chain, network, wallet, args } = params;
    const query: any = {
      chain,
      network,
      wallets: wallet._id,
      'wallets.0': { $exists: true }
    };
    if (wallet.chain === 'BTC' && ['testnet3', 'testnet4'].includes(wallet.network)) {
      query['network'] = wallet.network;
    }

    if (args) {
      if (args.startBlock || args.endBlock) {
        query.$or = [];
        if (args.includeMempool) {
          query.$or.push({ blockHeight: SpentHeightIndicators.pending });
        }
        const blockRangeQuery = {} as any;
        if (args.startBlock) {
          blockRangeQuery.$gte = Number(args.startBlock);
        }
        if (args.endBlock) {
          blockRangeQuery.$lte = Number(args.endBlock);
        }
        query.$or.push({ blockHeight: blockRangeQuery });
      } else {
        if (args.startDate) {
          const startDate = new Date(args.startDate);
          if (startDate.getTime()) {
            query.blockTimeNormalized = { $gte: new Date(args.startDate) };
          }
        }
        if (args.endDate) {
          const endDate = new Date(args.endDate);
          if (endDate.getTime()) {
            query.blockTimeNormalized = query.blockTimeNormalized || {};
            query.blockTimeNormalized.$lt = new Date(args.endDate);
          }
        }
      }
    }

    const transactionStream = TransactionStorage.collection
      .find(query)
      .sort({ blockTimeNormalized: 1 })
      .addCursorFlag('noCursorTimeout', true);
    const listTransactionsStream: any = new this.WalletStreamTransform(wallet);
    listTransactionsStream.jsonl = true;
    // close() resolves a promise; disposeOnce keeps it observed and single-shot
    const closeCursor = disposeOnce(
      async () => { await transactionStream.close(); },
      err => logger.warn(`Failed to close ${this.chain} wallet transaction cursor: %o`, err)
    );
    listTransactionsStream.on('close', closeCursor);
    listTransactionsStream.on('end', closeCursor);
    listTransactionsStream.on('error', closeCursor);
    // pipe() does not forward source errors; surface cursor failures on the returned
    // stream so the caller settles instead of hanging
    transactionStream.on('error', err => {
      closeCursor();
      if (!listTransactionsStream.destroyed) {
        listTransactionsStream.destroy(err);
      }
    });
    // start flowing only after the full lifecycle contract is installed
    transactionStream.pipe(listTransactionsStream);
    return listTransactionsStream;
  }

  async getWalletBalance(params: GetWalletBalanceParams): Promise<WalletBalanceType> {
    const query = {
      wallets: params.wallet._id,
      'wallets.0': { $exists: true },
      spentHeight: { $lt: SpentHeightIndicators.minimum },
      mintHeight: { $gt: SpentHeightIndicators.conflicting }
    };
    if (params.wallet.chain === 'BTC' && ['testnet3', 'testnet4'].includes(params.wallet.network)) {
      query['network'] = params.wallet.network;
    }
    return CoinStorage.getBalance({ query });
  }

  async getWalletBalanceAtTime(params: GetWalletBalanceAtTimeParams): Promise<WalletBalanceType> {
    const { chain, network, time } = params;
    const query = { wallets: params.wallet._id, 'wallets.0': { $exists: true } };
    if (params.wallet.chain === 'BTC' && ['testnet3', 'testnet4'].includes(params.wallet.network)) {
      query['network'] = params.wallet.network;
    }
    return CoinStorage.getBalanceAtTime({ query, time, chain, network });
  }

  async streamWalletUtxos(params: StreamWalletUtxosParams) {
    const { wallet, limit, args = {} } = params;
    const query: any = {
      wallets: wallet._id,
      'wallets.0': { $exists: true },
      mintHeight: { $gt: SpentHeightIndicators.conflicting }
    };
    if (wallet.chain === 'BTC' && ['testnet3', 'testnet4'].includes(wallet.network)) {
      query['network'] = wallet.network;
    }
    if (args.includeSpent !== 'true') {
      if (args.includePending === 'true') {
        query.spentHeight = { $lte: SpentHeightIndicators.pending };
      } else {
        query.spentHeight = { $lt: SpentHeightIndicators.pending };
      }
    }
    const tip = await this.getLocalTip(params);
    const tipHeight = tip ? tip.height : 0;
    const utxoTransform = (c: Partial<ICoin>): string => {
      let confirmations = 0;
      if (c.mintHeight && c.mintHeight >= 0) {
        confirmations = tipHeight - c.mintHeight + 1;
      }
      c.confirmations = confirmations;
      return CoinStorage._apiTransform(c) as string;
    };

    return Storage.apiStreamingFind(CoinStorage, query, { limit }, utxoTransform);
  }

  async getFee(params: GetEstimateSmartFeeParams) {
    const { chain, network, target, mode } = params;
    const cacheKey = `getFee-${chain}-${network}-${target}${mode ? '-' + mode.toLowerCase() : ''}`;
    return CacheStorage.getGlobalAndRefresh(
      cacheKey,
      async () => {
        return this.getRPC(chain, network).getEstimateSmartFee(Number(target), mode);
      },
      5 * CacheStorage.Times.Minute,
      Event.lastBlockTime(chain, network)
    );
  }

  async broadcastTransaction(params: BroadcastTransactionParams) {
    const { chain, network, rawTx } = params;
    const txids = new Array<string>();
    const rawTxs = typeof rawTx === 'string' ? [rawTx] : rawTx;
    for (const tx of rawTxs) {
      const txid = await this.getRPC(chain, network).sendTransaction(tx);
      txids.push(txid);
    }
    return txids.length === 1 ? txids[0] : txids;
  }

  async getCoinsForTx({ chain, network, txid }: { chain: string; network: string; txid: string }) {
    const readOptions = apiReadOptions();
    let found = await this.findTxAndCoins({ chain, network, txid }, readOptions);
    // a lagging secondary can lack the tx, or coins of it written by the same sync batch: reread them all
    if (readOptions.readPreference && !this.hasAllCoins({ chain, network }, found)) {
      found = await this.findTxAndCoins({ chain, network, txid }, {});
    }
    const { tx, inputs, outputs } = found;
    if (!tx) {
      throw new Error(`No such transaction ${txid}`);
    }

    const tip = await this.getLocalTip({ chain, network });
    const confirmations = (tip && tx.blockHeight! > -1) ? tip.height - tx.blockHeight! + 1 : 0;

    return {
      inputs: inputs.map(input => CoinStorage._apiTransform(input, { object: true, confirmations })),
      outputs: outputs.map(output => CoinStorage._apiTransform(output, { object: true, confirmations }))
    };
  }

  private async findTxAndCoins(
    { chain, network, txid }: { chain: string; network: string; txid: string },
    readOptions: ReturnType<typeof apiReadOptions>
  ) {
    // a txid can be on several chains or networks (e.g. history a chain shares with its parent)
    const tx = await TransactionStorage.collection.findOne({ chain, network, txid }, readOptions);
    if (!tx) {
      return { tx, inputs: [], outputs: [] };
    }
    const inputs = await CoinStorage.collection
      .find({ chain, network, spentTxid: txid }, readOptions)
      .addCursorFlag('noCursorTimeout', true)
      .toArray();
    const outputs = await CoinStorage.collection
      .find({ chain, network, mintTxid: txid }, readOptions)
      .addCursorFlag('noCursorTimeout', true)
      .toArray();
    return { tx, inputs, outputs };
  }

  /**
   * Every output of a tx is minted as a coin, and every input of a non-coinbase tx spends one. A count
   * the tx doc doesn't hold (missing, or -1) is not checked.
   */
  private hasAllCoins(
    { chain, network }: { chain: string; network: string },
    { tx, inputs, outputs }: { tx: IBtcTransaction | null; inputs: ICoin[]; outputs: ICoin[] }
  ) {
    if (!tx) {
      return false;
    }
    // a chain imported from its parent keeps the parent's counts for pre-fork txs, but only the coins
    // still unspent at the fork (see streamMintOps), so those coin sets are short by design
    const forkConfig = Config.chainConfig({ chain, network }) as IUtxoNetworkConfig | undefined;
    if (forkConfig?.parentChain && forkConfig.forkHeight && tx.blockHeight! >= 0 && tx.blockHeight! < forkConfig.forkHeight) {
      return true;
    }
    const inputCount = tx.coinbase ? 0 : tx.inputCount;
    return !(inputCount > inputs.length || tx.outputCount > outputs.length);
  }

  async getDailyTransactions(params: DailyTransactionsParams) {
    const { chain, network, startDate, endDate } = params;
    const formatDate = (d: Date) => new Date(d.toISOString().split('T')[0]);
    const todayTruncatedUTC = formatDate(new Date());
    let oneMonth = new Date(todayTruncatedUTC);
    oneMonth.setDate(todayTruncatedUTC.getDate() - 30);
    oneMonth = formatDate(oneMonth);

    const isValidDate = (d: string) => {
      return new Date(d).toString() !== 'Invalid Date';
    };
    const start = startDate && isValidDate(startDate) ? new Date(startDate) : oneMonth;
    const end = endDate && isValidDate(endDate) ? formatDate(new Date(endDate)) : todayTruncatedUTC;
    const results = await BitcoinBlockStorage.collection
      .aggregate<{ date: string; transactionCount: number }>([
        {
          $match: {
            chain,
            network,
            timeNormalized: {
              $gte: start,
              $lt: end
            }
          }
        },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m-%d',
                date: '$timeNormalized'
              }
            },
            transactionCount: {
              $sum: '$transactionCount'
            }
          }
        },
        {
          $project: {
            _id: 0,
            date: '$_id',
            transactionCount: '$transactionCount'
          }
        },
        {
          $sort: {
            date: 1
          }
        }
      ])
      .toArray();
    return {
      chain,
      network,
      results
    };
  }

  async getLocalTip({ chain, network }) {
    return BitcoinBlockStorage.getLocalTip({ chain, network });
  }

  /**
   * Get a series of hashes that come before a given height, or the 30 most recent hashes
   *
   * @returns {Promise<Array<string>>}
   */
  async getLocatorHashes(params): Promise<Array<string>> {
    const { chain, network, startHeight, endHeight } = params;
    const query =
      startHeight && endHeight
        ? {
          processed: true,
          chain,
          network,
          height: { $gt: startHeight, $lt: endHeight }
        }
        : {
          processed: true,
          chain,
          network
        };
    const locatorBlocks = await BitcoinBlockStorage.collection
      .find(query).sort({ height: -1 }).limit(30)
      .addCursorFlag('noCursorTimeout', true)
      .toArray();
    if (locatorBlocks.length < 2) {
      return [Array(65).join('0')];
    }
    return locatorBlocks.map(block => block.hash);
  }

  public isValid(params) {
    const { input } = params;

    if (this.isValidBlockOrTx(input)) {
      return { isValid: true, type: 'blockOrTx' };
    } else if (this.isValidAddress(params)) {
      return { isValid: true, type: 'addr' };
    } else if (this.isValidBlockIndex(input)) {
      return { isValid: true, type: 'blockOrTx' };
    } else {
      return { isValid: false, type: 'invalid' };
    }
  }

  private isValidBlockOrTx(inputValue: string): boolean {
    const regexp = /^[0-9a-fA-F]{64}$/;
    if (regexp.test(inputValue)) {
      return true;
    } else {
      return false;
    }
  }

  private isValidAddress(params): boolean {
    const { chain, network, input } = params;
    const addr = this.extractAddress(input);
    return !!Validation.validateAddress(chain, network, addr);
  }

  private isValidBlockIndex(inputValue): boolean {
    return isFinite(inputValue);
  }

  private extractAddress(address: string): string {
    const extractedAddress = address.replace(/^(bitcoincash:|bchtest:|bitcoin:)/i, '').replace(/\?.*/, '');
    return extractedAddress || address;
  }

  async getWalletAddresses(walletId: ObjectId) {
    const query = { chain: this.chain, wallet: walletId };
    return WalletAddressStorage.collection
      .find(query)
      .addCursorFlag('noCursorTimeout', true)
      .toArray();
  }

  async getBlockFee(params: {
    chain: string;
    network: string;
    blockId: string;
  }) {
    const { chain, network, blockId } = params;
    const transactions = blockId.length >= 64 
      ? await TransactionStorage.collection.find({ chain, network, blockHash: blockId }).toArray()
      : await TransactionStorage.collection.find({ chain, network, blockHeight: parseInt(blockId, 10) }).toArray();
    if (transactions.length <= 1)
      return { feeTotal: 0, mean: 0, median: 0, mode: 0 };

    let feeRateSum = 0;
    let feeTotal = 0;
    const feeRates: number[] = [];
    const freq = {};
    let mode = 0, maxCount = 0;
    for (const tx of transactions) {
      if (tx.coinbase) continue; // skip coinbase transaction
      const rate = tx.fee && tx.size ? tx.fee / tx.size : 0; // does not add fee rate 0 or divide by zero
      feeRates.push(rate);
      feeRateSum += rate;
      feeTotal += tx.fee || 0;
      
      freq[rate] = (freq[rate] || 0) + 1;
      if (freq[rate] > maxCount) {
        mode = rate;
        maxCount = freq[rate];
      }
    }
    const mean = feeRateSum / feeRates.length;
    feeRates.sort((a, b) => a - b);
    const median = feeRates.length % 2 === 1
      ? feeRates[Math.floor(feeRates.length / 2)]
      : (feeRates[feeRates.length / 2 - 1] + feeRates[feeRates.length / 2]) / 2;

    return { feeTotal, mean, median, mode };
  }
}
