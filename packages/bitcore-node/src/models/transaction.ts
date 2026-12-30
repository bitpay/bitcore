import { Readable, Transform } from 'stream';
import { ObjectID } from 'bson';
import { Collection } from 'mongodb';
import { LoggifyClass } from '../decorators/Loggify';
import logger from '../logger';
import { Libs } from '../providers/libs';
import { Config } from '../services/config';
import { StorageService } from '../services/storage';
import { SpentHeightIndicators } from '../types/Coin';
import { TransactionJSON } from '../types/Transaction';
import { TransformOptions } from '../types/TransformOptions';
import { BitcoinTransaction } from '../types/namespaces/Bitcoin';
import { partition, uniqBy } from '../utils';
import { MongoBound } from './base';
import { BaseTransaction, ITransaction } from './baseTransaction';
import { CoinStorage, ICoin } from './coin';
import { EventStorage } from './events';
import { IWalletAddress, WalletAddressStorage } from './walletAddress';

export { ITransaction };

const { onlyWalletEvents } = Config.get().services.event;
function shouldFire(obj: { wallets?: Array<ObjectID> }) {
  return !onlyWalletEvents || (onlyWalletEvents && obj.wallets && obj.wallets.length > 0);
}
const MAX_BATCH_SIZE = 50000;
// smallest bulkWrite MongoWriteStream sends, so small batches are one command and large ones are still parallel
const MIN_BULK_WRITE_SIZE = 100;
// mintTxids per pruneMempool coin query
const PRUNE_MEMPOOL_QUERY_SIZE = 1000;

export type IBtcTransaction = ITransaction & {
  coinbase: boolean;
  locktime: number;
  inputCount: number;
  outputCount: number;
  size: number;
};

export type TaggedBitcoinTx = BitcoinTransaction & { wallets: Array<ObjectID> };

export interface MintOp {
  updateOne: {
    filter: {
      mintTxid: string;
      mintIndex: number;
      chain: string;
      network: string;
    };
    update: {
      $set: {
        chain: string;
        network: string;
        address: string;
        mintHeight: number;
        coinbase: boolean;
        value: number;
        script: Buffer;
        spentTxid?: string;
        spentHeight?: SpentHeightIndicators;
        wallets?: Array<ObjectID>;
      };
      $setOnInsert?: {
        spentHeight: SpentHeightIndicators;
        wallets?: Array<ObjectID>;
      };
    };
    upsert: true;
    forceServerObjectId: true;
  };
}

export interface SpendOp {
  updateOne: {
    filter: {
      mintTxid: string;
      mintIndex: number;
      spentHeight: { $lt: SpentHeightIndicators };
      chain: string;
      network: string;
    };
    update: { $set: { spentTxid: string; spentHeight: number } };
  };
}

export interface TxOp {
  updateOne: {
    filter: { txid: string; chain: string; network: string };
    update: {
      $set: {
        chain: string;
        network: string;
        blockHeight: number;
        blockHash?: string;
        blockTime?: Date;
        blockTimeNormalized?: Date;
        coinbase: boolean;
        fee: number;
        size: number;
        locktime: number;
        inputCount: number;
        outputCount: number;
        value: number;
        wallets: Array<ObjectID>;
        mempoolTime?: Date;
      };
      $setOnInsert?: TxOp['updateOne']['update']['$set'];
    };
    upsert: true;
    forceServerObjectId: true;
  };
}

const getUpdatedBatchIfMempool = (batch, height) =>
  height >= SpentHeightIndicators.minimum ? batch : batch.map(op => TransactionStorage.toMempoolSafeUpsert(op, height));

export class MempoolSafeTransform extends Transform {
  constructor(private height: number) {
    super({ objectMode: true });
  }

  async _transform(
    coinBatch: Array<{ updateOne: { filter: any; update: { $set: any; $setOnInsert?: any } } }>,
    _,
    done
  ) {
    done(null, getUpdatedBatchIfMempool(coinBatch, this.height));
  }
}

export class MempoolCoinEventTransform extends Transform {
  constructor(private height: number) {
    super({ objectMode: true });
  }

  _transform(coinBatch: Array<MintOp>, _, done) {
    if (this.height < SpentHeightIndicators.minimum) {
      const eventPayload = coinBatch
        .map(coinOp => {
          const coin = {
            ...coinOp.updateOne.update.$set,
            ...coinOp.updateOne.filter,
            ...coinOp.updateOne.update.$setOnInsert
          };
          const address = coin.address;
          return { address, coin };
        })
        .filter(({ coin }) => shouldFire(coin));
      EventStorage.signalAddressCoins(eventPayload);
    }
    done(null, coinBatch);
  }
}

export class MempoolTxEventTransform extends Transform {
  constructor(private height: number) {
    super({ objectMode: true });
  }

  _transform(txBatch: Array<TxOp>, _, done) {
    if (this.height < SpentHeightIndicators.minimum) {
      const eventPayload = txBatch
        .map(op => ({ ...op.updateOne.update.$set, ...op.updateOne.filter, ...op.updateOne.update.$setOnInsert }))
        .filter(shouldFire);
      EventStorage.signalTxs(eventPayload);
    }
    done(null, txBatch);
  }
}

/**
 * Pipes source through the transforms and resolves when the last one has finished writing.
 * Rejects on the first error of any stage, since pipe() doesn't forward errors.
 */
function pipeThrough(source: Readable, ...transforms: Transform[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let stream: Readable = source;
    for (const transform of transforms) {
      transform.on('error', reject);
      stream = stream.pipe(transform);
    }
    stream.on('finish', () => resolve());
  });
}

export class MongoWriteStream extends Transform {
  constructor(private collection: Collection) {
    super({ objectMode: true });
  }

  async _transform(data: Array<any>, _, done) {
    const chunkSize = Math.max(MIN_BULK_WRITE_SIZE, Math.ceil(data.length / Config.get().maxPoolSize));
    // the ops of a stage are independent upserts or updates, so the server needn't stop at the first failure
    try {
      await Promise.all(partition(data, chunkSize).map(batch => this.collection.bulkWrite(batch, { ordered: false })));
    } catch (err) {
      // without this the rejection is unhandled and the stream (and batchImport) never settles
      return done(err as Error);
    }
    done(null, data);
  }
}

export class PruneMempoolStream extends Transform {
  constructor(private chain: string, private network: string, private initialSyncComplete: boolean) {
    super({ objectMode: true });
  }

  async _transform(spendOps: Array<SpendOp>, _, done) {
    try {
      await TransactionStorage.pruneMempool({
        chain: this.chain,
        network: this.network,
        initialSyncComplete: this.initialSyncComplete,
        spendOps
      });
    } catch (err) {
      return done(err as Error);
    }
    done(null, spendOps);
  }
}

@LoggifyClass
export class TransactionModel extends BaseTransaction<IBtcTransaction> {
  constructor(storage?: StorageService) {
    super(storage);
  }

  async batchImport(params: {
    txs: Array<BitcoinTransaction>;
    height: number;
    mempoolTime?: Date;
    blockTime?: Date;
    blockHash?: string;
    blockTimeNormalized?: Date;
    parentChain?: string;
    forkHeight?: number;
    chain: string;
    network: string;
    initialSyncComplete: boolean;
  }) {
    const { initialSyncComplete, height, chain, network } = params;
    const mintStream = new Readable({
      objectMode: true,
      read: () => {}
    });

    const spentStream = new Readable({
      objectMode: true,
      read: () => {}
    });

    const txStream = new Readable({
      objectMode: true,
      read: () => {}
    });

    this.streamMintOps({ ...params, mintStream });
    await pipeThrough(
      mintStream,
      new MempoolSafeTransform(height),
      new MongoWriteStream(CoinStorage.collection),
      new MempoolCoinEventTransform(height)
    );

    this.streamSpendOps({ ...params, spentStream });
    await pipeThrough(
      spentStream,
      new PruneMempoolStream(chain, network, initialSyncComplete),
      new MongoWriteStream(CoinStorage.collection)
    );

    this.streamTxOps({ ...params, txs: params.txs as TaggedBitcoinTx[], txStream });
    await pipeThrough(
      txStream,
      new MempoolSafeTransform(height),
      new MongoWriteStream(TransactionStorage.collection),
      new MempoolTxEventTransform(height)
    );
  }

  async streamTxOps(params: {
    txs: Array<TaggedBitcoinTx>;
    height: number;
    blockTime?: Date;
    blockHash?: string;
    blockTimeNormalized?: Date;
    parentChain?: string;
    forkHeight?: number;
    initialSyncComplete: boolean;
    chain: string;
    network: string;
    mempoolTime?: Date;
    txStream: Readable;
  }) {
    const {
      blockHash,
      blockTime,
      blockTimeNormalized,
      chain,
      height,
      network,
      parentChain,
      forkHeight,
      mempoolTime
    } = params;
    if (parentChain && forkHeight && height < forkHeight) {
      const parentTxs = await TransactionStorage.collection
        .find({ blockHeight: height, chain: parentChain, network })
        .toArray();
      params.txStream.push(
        parentTxs.map(parentTx => {
          return {
            updateOne: {
              filter: { txid: parentTx.txid, chain, network },
              update: {
                $set: {
                  chain,
                  network,
                  blockHeight: height,
                  blockHash,
                  blockTime,
                  blockTimeNormalized,
                  coinbase: parentTx.coinbase,
                  fee: parentTx.fee,
                  size: parentTx.size,
                  locktime: parentTx.locktime,
                  inputCount: parentTx.inputCount,
                  outputCount: parentTx.outputCount,
                  value: parentTx.value,
                  wallets: [],
                  ...(mempoolTime && { mempoolTime })
                }
              },
              upsert: true,
              forceServerObjectId: true
            }
          };
        })
      );
    } else {
      let spentQuery;
      if (height > 0) {
        spentQuery = { spentHeight: height, chain, network };
      } else {
        spentQuery = { spentTxid: { $in: params.txs.map(tx => tx._hash) }, chain, network };
      }
      const spent = await CoinStorage.collection
        .find(spentQuery)
        .project({ spentTxid: 1, value: 1, wallets: 1 })
        .toArray();
      interface CoinGroup {
        [txid: string]: { total: number; wallets: Array<ObjectID> };
      }
      const groupedSpends = spent.reduce<CoinGroup>((agg, coin) => {
        if (!agg[coin.spentTxid]) {
          agg[coin.spentTxid] = {
            total: coin.value,
            wallets: coin.wallets ? [...coin.wallets] : []
          };
        } else {
          agg[coin.spentTxid].total += coin.value;
          agg[coin.spentTxid].wallets.push(...coin.wallets);
        }
        return agg;
      }, {});

      let txBatch = new Array<TxOp>();
      for (const tx of params.txs) {
        const txid = tx._hash!;
        const spent = groupedSpends[txid] || {};
        const mintedWallets = tx.wallets || [];
        const spentWallets = spent.wallets || [];
        const txWallets = mintedWallets.concat(spentWallets);
        const wallets = uniqBy(txWallets, wallet => wallet.toHexString());
        let fee = 0;
        if (groupedSpends[txid]) {
          // TODO: Fee is negative for mempool txs
          fee = groupedSpends[txid].total - tx.outputAmount;
          if (fee < 0) {
            logger.debug('Negative fee %o %o %o', txid, groupedSpends[txid], tx.outputAmount);
          }
        }

        txBatch.push({
          updateOne: {
            filter: { txid, chain, network },
            update: {
              $set: {
                chain,
                network,
                blockHeight: height,
                blockHash,
                blockTime,
                blockTimeNormalized,
                coinbase: tx.isCoinbase(),
                fee,
                size: tx.toBuffer().length,
                locktime: tx.nLockTime,
                inputCount: tx.inputs.length,
                outputCount: tx.outputs.length,
                value: tx.outputAmount,
                wallets,
                ...(mempoolTime && { mempoolTime })
              }
            },
            upsert: true,
            forceServerObjectId: true
          }
        });

        if (txBatch.length > MAX_BATCH_SIZE) {
          params.txStream.push(txBatch);
          txBatch = new Array<TxOp>();
        }
      }
      if (txBatch.length) {
        params.txStream.push(txBatch);
      }
      params.txStream.push(null);
    }
  }

  async tagMintBatch(params: {
    chain: string;
    network: string;
    initialSyncComplete: boolean;
    mintBatch: Array<MintOp>;
    txs: Array<BitcoinTransaction>;
  }) {
    const { chain, network, initialSyncComplete, mintBatch } = params;
    const walletConfig = Config.for('api').wallets;
    if (!initialSyncComplete && !(walletConfig && walletConfig.allowCreationBeforeCompleteSync)) {
      return;
    }

    // wallets by address: one index-only query per 1000 distinct output addresses
    const addressChunkSize = 1000;
    const addresses = Array.from(new Set(mintBatch.map(mintOp => mintOp.updateOne.update.$set.address)));
    const chunks = new Array<string[]>();
    for (let i = 0; i < addresses.length; i += addressChunkSize) {
      chunks.push(addresses.slice(i, i + addressChunkSize));
    }
    const results: IWalletAddress[][] = await Promise.all(
      chunks.map(chunk =>
        WalletAddressStorage.collection
          .find({ address: { $in: chunk }, chain, network }, { batchSize: 10000 })
          .project({ _id: 0, wallet: 1, address: 1 })
          .toArray()
      )
    );
    const walletsByAddress = new Map<string, ObjectID[]>();
    for (const { address, wallet } of results.flat()) {
      const wallets = walletsByAddress.get(address) || [];
      wallets.push(wallet);
      walletsByAddress.set(address, wallets);
    }
    if (!walletsByAddress.size) {
      return;
    }

    // every op in the batch is tagged, even with no wallets; each tx gets its outputs' wallets in output order
    const walletsByTxid = new Map<string, ObjectID[]>();
    for (const mintOp of mintBatch) {
      const wallets = [...(walletsByAddress.get(mintOp.updateOne.update.$set.address) || [])];
      mintOp.updateOne.update.$set.wallets = wallets;
      if (mintOp.updateOne.update.$setOnInsert) {
        delete mintOp.updateOne.update.$setOnInsert.wallets;
        if (!Object.keys(mintOp.updateOne.update.$setOnInsert).length) {
          delete mintOp.updateOne.update.$setOnInsert;
        }
      }
      const txWallets = walletsByTxid.get(mintOp.updateOne.filter.mintTxid) || [];
      // not push(...wallets): an address can belong to more wallets than a call can take as arguments
      for (const wallet of wallets) {
        txWallets.push(wallet);
      }
      walletsByTxid.set(mintOp.updateOne.filter.mintTxid, txWallets);
    }
    for (const tx of params.txs as Array<TaggedBitcoinTx>) {
      tx.wallets = walletsByTxid.get(tx._hash!) || [];
    }
  }

  async streamMintOps(params: {
    txs: Array<BitcoinTransaction>;
    height: number;
    parentChain?: string;
    forkHeight?: number;
    initialSyncComplete: boolean;
    chain: string;
    network: string;
    mintStream: Readable;
  }) {
    const { chain, height, network, parentChain, forkHeight } = params;
    const parentChainCoinsMap = new Map();
    if (parentChain && forkHeight && height < forkHeight) {
      const parentChainCoins = await CoinStorage.collection
        .find({
          chain: parentChain,
          network,
          mintHeight: height,
          $or: [{ spentHeight: { $lt: SpentHeightIndicators.minimum } }, { spentHeight: { $gte: forkHeight } }]
        })
        .project({ mintTxid: 1, mintIndex: 1 })
        .toArray();
      for (const parentChainCoin of parentChainCoins) {
        parentChainCoinsMap.set(`${parentChainCoin.mintTxid}:${parentChainCoin.mintIndex}`, true);
      }
    }
    let mintBatch = new Array<MintOp>();
    // a tx's outputs always land in one mint batch; tag each batch's txs from that batch alone
    let batchTxs = new Array<BitcoinTransaction>();
    for (const tx of params.txs) {
      tx._hash = tx.hash;
      batchTxs.push(tx);
      const isCoinbase = tx.isCoinbase();
      for (const [index, output] of tx.outputs.entries()) {
        if (
          parentChain &&
          forkHeight &&
          height < forkHeight &&
          (!parentChainCoinsMap.size || !parentChainCoinsMap.get(`${tx._hash}:${index}`))
        ) {
          continue;
        }
        let address = '';
        if (output.script) {
          address = output.script.toAddress(network).toString(true);
          if (address === 'false' && output.script.classify() === 'Pay to public key') {
            const hash = Libs.get(chain).lib.crypto.Hash.sha256ripemd160(output.script.chunks[0].buf);
            address = Libs.get(chain)
              .lib.Address(hash, network)
              .toString(true);
          }
        }
        mintBatch.push({
          updateOne: {
            filter: {
              mintTxid: tx._hash,
              mintIndex: index,
              chain,
              network
            },
            update: {
              $set: {
                chain,
                network,
                address,
                mintHeight: height,
                coinbase: isCoinbase,
                value: output.satoshis,
                script: output.script && output.script.toBuffer()
              },
              $setOnInsert: {
                spentHeight: SpentHeightIndicators.unspent,
                wallets: []
              }
            },
            upsert: true,
            forceServerObjectId: true
          }
        });
      }
      if (mintBatch.length >= MAX_BATCH_SIZE) {
        await this.tagMintBatch({ ...params, mintBatch, txs: batchTxs });
        params.mintStream.push(mintBatch);
        mintBatch = new Array<MintOp>();
        batchTxs = new Array<BitcoinTransaction>();
      }
    }
    if (mintBatch.length) {
      await this.tagMintBatch({ ...params, mintBatch, txs: batchTxs });
      params.mintStream.push(mintBatch);
    }
    params.mintStream.push(null);
    mintBatch = new Array<MintOp>();
  }

  streamSpendOps(params: {
    txs: Array<BitcoinTransaction>;
    height: number;
    parentChain?: string;
    forkHeight?: number;
    chain: string;
    network: string;
    spentStream: Readable;
  }) {
    const { chain, network, height, parentChain, forkHeight } = params;
    if (parentChain && forkHeight && height < forkHeight) {
      params.spentStream.push(null);
      return;
    }
    let spendOpsBatch = new Array<SpendOp>();
    for (const tx of params.txs) {
      if (tx.isCoinbase()) {
        continue;
      }
      for (const input of tx.inputs) {
        const inputObj = input.toObject();
        const updateQuery = {
          updateOne: {
            filter: {
              mintTxid: inputObj.prevTxId,
              mintIndex: inputObj.outputIndex,
              spentHeight: { $lt: SpentHeightIndicators.minimum },
              chain,
              network
            },
            update: {
              $set: { spentTxid: tx._hash || tx.hash, spentHeight: height, sequenceNumber: inputObj.sequenceNumber }
            }
          }
        };
        spendOpsBatch.push(updateQuery);
      }
      if (spendOpsBatch.length > MAX_BATCH_SIZE) {
        params.spentStream.push(spendOpsBatch);
        spendOpsBatch = new Array<SpendOp>();
      }
    }
    if (spendOpsBatch.length) {
      params.spentStream.push(spendOpsBatch);
    }
    params.spentStream.push(null);
    spendOpsBatch = new Array<SpendOp>();
  }

  async findAllRelatedOutputs(forTx: string) {
    const seen = {};
    const allRelatedCoins: ICoin[] = [];
    const txCoins = await CoinStorage.collection.find({ mintTxid: forTx, mintHeight: { $ne: SpentHeightIndicators.conflicting } }).toArray();
    for (const coin of txCoins) {
      allRelatedCoins.push(coin);
      seen[coin.mintTxid] = true;
      if (coin.spentTxid && !seen[coin.spentTxid]) {
        const outputs = await this.findAllRelatedOutputs(coin.spentTxid);
        allRelatedCoins.push(...outputs);
      }
    }
    return allRelatedCoins;
  }

  async *yieldRelatedOutputs(forTx: string): AsyncGenerator<ICoin> {
    const seen = {};
    const batchStream = CoinStorage.collection.find({ mintTxid: forTx, mintHeight: { $ne: SpentHeightIndicators.conflicting } });

    for await (const coin of batchStream as AsyncIterable<ICoin>) {
      seen[coin.mintTxid] = true;
      yield coin;
      
      if (coin.spentTxid && !seen[coin.spentTxid]) {
        yield * this.yieldRelatedOutputs(coin.spentTxid);
        seen[coin.spentTxid] = true;
      }
    }
  }

  async pruneMempool(params: {
    chain: string;
    network: string;
    spendOps: Array<SpendOp>;
    initialSyncComplete: boolean;
  }) {
    const { chain, network, spendOps, initialSyncComplete } = params;
    if (!initialSyncComplete || !spendOps.length) {
      return;
    }

    // pending spends of the outpoints this batch spends, by outpoint
    const pendingSpends = new Map<string, string>();
    const mintTxids = Array.from(new Set(spendOps.map(spendOp => spendOp.updateOne.filter.mintTxid)));
    for (let i = 0; i < mintTxids.length; i += PRUNE_MEMPOOL_QUERY_SIZE) {
      const coins = await CoinStorage.collection
        .find(
          {
            chain,
            network,
            spentHeight: SpentHeightIndicators.pending,
            mintTxid: { $in: mintTxids.slice(i, i + PRUNE_MEMPOOL_QUERY_SIZE) }
          },
          { batchSize: 10000 }
        )
        // without the hint, Mongo 3.6 can plan this $in as a scan of every coin on the chain
        .hint({ mintTxid: 1, mintIndex: 1 })
        .project({ _id: 0, mintTxid: 1, mintIndex: 1, spentTxid: 1 })
        .toArray();
      for (const coin of coins) {
        pendingSpends.set(`${coin.mintTxid}:${coin.mintIndex}`, coin.spentTxid);
      }
    }

    // a pending coin spent by a different tx than the one now spending it means that tx conflicts;
    // invalidate each conflicting tx once, as replaced by the first tx in the batch it conflicts with
    const replacedBy = new Map<string, string>();
    for (const spendOp of spendOps) {
      const { mintTxid, mintIndex } = spendOp.updateOne.filter;
      const spender = spendOp.updateOne.update.$set.spentTxid;
      const pendingSpender = pendingSpends.get(`${mintTxid}:${mintIndex}`);
      if (pendingSpender !== undefined && pendingSpender !== spender && !replacedBy.has(pendingSpender)) {
        replacedBy.set(pendingSpender, spender);
      }
    }
    for (const [invalidTxid, replacedByTxid] of replacedBy) {
      await this._invalidateTx({ chain, network, invalidTxid, replacedByTxid, simple: true });
    }
  }

  async _invalidateTx(params: {
    chain: string;
    network: string;
    invalidTxid: string;
    replacedByTxid?: string; // only provided at the beginning of the ancestral tree. Txs that spend unconfirmed outputs aren't "replaced"
    invalidParentTxids?: string[]; // empty at the beginning of the ancestral tree.
    simple?: boolean; // if true, don't invalidate descendants
  }) {
    const { chain, network, invalidTxid, replacedByTxid, invalidParentTxids = [], simple } = params;
    
    if (!simple) {
      const spentOutputsQuery = {
        chain,
        network,
        spentHeight: SpentHeightIndicators.pending,
        mintTxid: invalidTxid
      };

      // spent outputs of invalid tx
      const spentOutputsStream = CoinStorage.collection.find(spentOutputsQuery);
      const seenTxids = new Set();
      let output: ICoin | null;

      while ((output = await spentOutputsStream.next())) {
        if (!output.spentTxid || seenTxids.has(output.spentTxid)) {
          continue;
        }
        // invalidate descendent tx (tx spending unconfirmed UTXO)
        await this._invalidateTx({ chain, network, invalidTxid: output.spentTxid, invalidParentTxids: [...invalidParentTxids, invalidTxid], simple });
      }
    }

    const setTx: { blockHeight: number; replacedByTxid?: string } = { blockHeight: SpentHeightIndicators.conflicting };
    if (replacedByTxid) {
      setTx.replacedByTxid = replacedByTxid;
    }

    await Promise.all([
      // Tx
      this.collection.updateMany(
        { chain, network, txid: invalidTxid },
        { $set: setTx }
      ),
      // Tx Outputs
      CoinStorage.collection.updateMany(
        { chain, network, mintTxid: invalidTxid },
        { $set: { mintHeight: SpentHeightIndicators.conflicting } }
      ),
      // Tx Inputs
      CoinStorage.collection.updateMany(
        // the `mintTxid: { $nin: invalidParentTxids }` ensures that an invalid parent tx's outputs aren't marked "unspent"
        { chain, network, spentTxid: invalidTxid, mintTxid: { $nin: invalidParentTxids }, spentHeight: SpentHeightIndicators.pending },
        { $set: { spentHeight: SpentHeightIndicators.unspent, spentTxid: '' } }
      )
    ]);
  }

  _apiTransform(tx: Partial<MongoBound<IBtcTransaction>>, options?: TransformOptions): TransactionJSON | string {
    const transaction: TransactionJSON = {
      txid: tx.txid || '',
      network: tx.network || '',
      chain: tx.chain || '',
      blockHeight: tx.blockHeight || -1,
      blockHash: tx.blockHash || '',
      blockTime: tx.blockTime ? tx.blockTime.toISOString() : '',
      blockTimeNormalized: tx.blockTimeNormalized ? tx.blockTimeNormalized.toISOString() : '',
      coinbase: tx.coinbase || false,
      locktime: tx.locktime || -1,
      inputCount: tx.inputCount || -1,
      outputCount: tx.outputCount || -1,
      size: tx.size || -1,
      fee: tx.fee || -1,
      value: tx.value || -1
    };
    if (tx.blockHeight === SpentHeightIndicators.conflicting) {
      transaction.replacedByTxid = tx.replacedByTxid || '';
    }
    if (options && options.object) {
      return transaction;
    }
    return JSON.stringify(transaction);
  }
}
export const TransactionStorage = new TransactionModel();
