import * as async from 'async';
import _ from 'lodash';
import * as mongodb from 'mongodb';
import preconditions from 'preconditions';
import { BCHAddressTranslator } from './bchaddresstranslator'; // only for migration
import { Common } from './common';
import logger from './logger';
import {
  Address,
  Advertisement,
  Copayer,
  Email,
  IOnrampWebhookEvent,
  IStoreOnrampWebhookEventResult,
  IStoredOnrampWebhookEvent,
  Notification,
  Preferences,
  PushNotificationSub,
  Session,
  TxNote,
  TxProposal,
  Wallet
} from './model';
import { TssKeyGenModel } from './model/tsskeygen';
import { TssSigGenModel } from './model/tsssign';
import type { ITssKeyMessageObject } from './model/tsskeygen';
import type { ITssSigMessageObject } from './model/tsssign';
import type { Db } from 'mongodb';

const $ = preconditions.singleton();

const collections = {
  // Duplciated in helpers.. TODO
  WALLETS: 'wallets',
  TXS: 'txs',
  ADDRESSES: 'addresses',
  ADVERTISEMENTS: 'advertisements',
  NOTIFICATIONS: 'notifications',
  COPAYERS_LOOKUP: 'copayers_lookup',
  PREFERENCES: 'preferences',
  EMAIL_QUEUE: 'email_queue',
  CACHE: 'cache',
  FIAT_RATES2: 'fiat_rates2',
  TX_NOTES: 'tx_notes',
  SESSIONS: 'sessions',
  PUSH_NOTIFICATION_SUBS: 'push_notification_subs',
  TX_CONFIRMATION_SUBS: 'tx_confirmation_subs',
  LOCKS: 'locks',
  TSS_KEYGEN: 'tss_keygen',
  TSS_SIGN: 'tss_sign',
  ONRAMP_WEBHOOK_EVENTS: 'onramp_webhook_events',
  WALLET_RESYNCS: 'wallet_resyncs'
};

const Defaults = Common.Defaults;
const Utils = Common.Utils;

const ObjectID = mongodb.ObjectID;
const ONRAMP_WEBHOOK_EVENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const requireOnrampValue = (value: string | undefined, name: string): string => {
  if (typeof value !== 'string' || !value.trim()) {
    // Flagged so the route answers 400 instead of 503: no amount of partner
    // retries will add a field the payload never carried.
    const err: any = new Error(`Missing onramp webhook ${name}`);
    err.invalidPayload = true;
    throw err;
  }
  return value;
};

const requireOnrampIdPart = (value: string | undefined, name: string) => {
  return encodeURIComponent(requireOnrampValue(value, name));
};

const onrampDocumentId = (prefix: string, parts: Array<{ name: string; value: string }>) => {
  return [prefix, ...parts.map(part => requireOnrampIdPart(part.value, part.name))].join(':');
};

const isDuplicateKeyError = (err: any) => err && err.code === 11000;

const objectIdDate = function(date) {
  return Math.floor(date / 1000).toString(16) + '0000000000000000';
};

/** The mark of a wallet resync that did not finish: which resync it was and when to try again (ms) */
export interface IWalletResync {
  owner: string;
  retryOn: number;
}

export class Storage {
  static BCHEIGHT_KEY = 'bcheight';
  static collections = collections;
  db: Db;
  client: any;

  constructor(opts: { db?: Db } = {}) {
    opts = opts || {};
    this.db = opts.db!;
  }

  static createIndexes(db) {
    logger.info('Creating DB indexes');
    if (!db.collection) {
      logger.error('DB not ready: [storage.ts] no db.collection');
      return;
    }
    db.collection(collections.WALLETS).createIndex({
      id: 1
    });
    db.collection(collections.WALLET_RESYNCS).createIndex({ walletId: 1 }, { unique: true });
    db.collection(collections.COPAYERS_LOOKUP).createIndex({
      copayerId: 1
    });
    db.collection(collections.COPAYERS_LOOKUP).createIndex({
      walletId: 1
    });
    db.collection(collections.TXS).createIndex({
      walletId: 1,
      id: 1
    });
    db.collection(collections.TXS).createIndex({
      walletId: 1,
      isPending: 1,
      txid: 1
    });
    db.collection(collections.TXS).createIndex({
      walletId: 1,
      createdOn: -1
    });
    db.collection(collections.TXS).createIndex({
      txid: 1
    });
    db.collection(collections.NOTIFICATIONS).createIndex({
      walletId: 1,
      id: 1
    });
    db.collection(collections.ADVERTISEMENTS).createIndex(
      {
        advertisementId: 1,
        title: 1
      },
      { unique: true }
    );
    db.collection(collections.ADDRESSES).createIndex({
      walletId: 1,
      createdOn: 1
    });
    db.collection(collections.ADDRESSES).createIndex(
      {
        address: 1,
        coin: 1
      },
      { unique: true }
    );
    db.collection(collections.ADDRESSES).createIndex({
      address: 1,
      beRegistered: 1
    });
    db.collection(collections.ADDRESSES).createIndex({
      walletId: 1,
      address: 1
    });
    db.collection(collections.ADDRESSES).createIndex(
      {
        walletId: 1,
        beRegistered: 1
      },
      { background: true } // only matters before MongoDB 4.2, where a foreground build locks the database
    );
    db.collection(collections.EMAIL_QUEUE).createIndex({
      id: 1
    });
    db.collection(collections.EMAIL_QUEUE).createIndex({
      notificationId: 1
    });
    db.collection(collections.CACHE).createIndex({
      walletId: 1,
      type: 1,
      key: 1
    });
    db.collection(collections.TX_NOTES).createIndex({
      walletId: 1,
      txid: 1
    });
    db.collection(collections.PREFERENCES).createIndex({
      walletId: 1
    });
    db.collection(collections.FIAT_RATES2).createIndex({
      coin: 1,
      code: 1,
      ts: 1
    });
    db.collection(collections.PUSH_NOTIFICATION_SUBS).createIndex({
      copayerId: 1
    });
    db.collection(collections.TX_CONFIRMATION_SUBS).createIndex({
      copayerId: 1,
      txid: 1
    });
    db.collection(collections.TX_CONFIRMATION_SUBS).createIndex({
      isActive: 1,
      txid: 1,
      copayerId: 1
    });
    db.collection(collections.TX_CONFIRMATION_SUBS).createIndex(
      {
        isActive: 1,
        chain: 1,
        network: 1,
        createdOn: 1
      },
      { partialFilterExpression: { chain: { $exists: true } } }
    );
    db.collection(collections.SESSIONS).createIndex({
      copayerId: 1
    });
    db.collection(collections.TSS_KEYGEN).createIndex({
      id: 1
    }, { unique: true });
    db.collection(collections.TSS_SIGN).createIndex({
      id: 1
    }, { unique: true });
    db.collection(collections.ONRAMP_WEBHOOK_EVENTS).createIndex({
      partner: 1,
      env: 1,
      externalId: 1,
      updatedAt: -1
    });
    db.collection(collections.ONRAMP_WEBHOOK_EVENTS).createIndex({
      expiresAt: 1
    }, { expireAfterSeconds: 0 });
  }

  connect(opts, cb) {
    opts = opts || {};
    if (this.db) return cb();
    const config = opts.mongoDb || {};

    if (opts.secondaryPreferred) {
      if (config.uri.indexOf('?') > 0) {
        config.uri = config.uri + '&';
      } else {
        config.uri = config.uri + '?';
      }
      config.uri = config.uri + 'readPreference=secondaryPreferred';
      logger.info('Read operations set to secondaryPreferred');
    }

    if (!config.dbname) {
      logger.error('No dbname at config.');
      return cb(new Error('No dbname at config.'));
    }

    mongodb.MongoClient.connect(config.uri, { useUnifiedTopology: true }, (err, client) => {
      if (err) {
        logger.error('Unable to connect to the mongoDB. Check the credentials.');
        return cb(err);
      }
      this.db = client.db(config.dbname);
      this.client = client;

      logger.info(`Connection established to db: ${config.uri}`);

      Storage.createIndexes(this.db);
      return cb();
    });
  }

  disconnect(cb) {
    if (this.client) {
      this.client.close(err => {
        if (err) return cb(err);
        this.db = null!;
        this.client = null;
        return cb();
      });
    } else {
      return cb();
    }
  }

  fetchWallet(id, cb: (err?: any, wallet?: Wallet) => void) {
    if (!this.db) return cb('not ready');

    this.db.collection(collections.WALLETS).findOne(
      {
        id
      },
      (err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        return cb(null, Wallet.fromObj(result));
      }
    );
  }

  storeWallet(wallet, cb) {
    this.db.collection(collections.WALLETS).replaceOne(
      {
        id: wallet.id
      },
      wallet.toObject(),
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  storeWalletAndUpdateCopayersLookup(wallet, cb) {
    const copayerLookups = (wallet.copayers || []).map(copayer => {
      try {
        $.checkState(copayer.requestPubKeys, 'Failed state: copayer.requestPubkeys undefined at <storeWalletAndUpdateCopayersLookup()>');
      } catch (e) {
        return cb(e);
      }

      return {
        copayerId: copayer.id,
        walletId: wallet.id,
        requestPubKeys: copayer.requestPubKeys
      };
    });

    this.db.collection(collections.COPAYERS_LOOKUP).deleteMany(
      {
        walletId: wallet.id
      },
      {
        w: 1
      },
      err => {
        if (err) return cb(err);
        this.db.collection(collections.COPAYERS_LOOKUP).insertMany(
          copayerLookups,
          {
            w: 1
          },
          err => {
            if (err) return cb(err);
            return this.storeWallet(wallet, cb);
          }
        );
      }
    );
  }

  async fetchCopayerLookup(copayerId: string): Promise<Copayer | undefined> {
    const result = await this.db.collection(collections.COPAYERS_LOOKUP).findOne({ copayerId });
    if (!result) return;
    if (!result.requestPubKeys) {
      result.requestPubKeys = [
        {
          key: result.requestPubKey,
          signature: result.signature
        }
      ];
    }

    return Copayer.fromObj(result);
  }

  // TODO: should be done client-side
  // Callers that already have the wallet pass it, to save reading it again
  _completeTxData(walletId: string, txs: TxProposal | TxProposal[], cb: (err?: any, txs?: TxProposal | TxProposal[]) => void, wallet?: Wallet) {
    const complete = (err, wallet: Wallet) => {
      if (err) return cb(err);
      for (const tx of ([] as TxProposal[]).concat(txs) as TxProposal[]) {
        tx.derivationStrategy = wallet.derivationStrategy || 'BIP45';
        tx.creatorName = wallet.getCopayer(tx.creatorId)!.name;
        for (const action of tx.actions) {
          action.copayerName = wallet.getCopayer(action.copayerId)!.name;
        }

        if (tx.status == 'accepted')
          tx.raw = tx.getRawTx();
      }
      return cb(null, txs);
    };
    if (wallet) return complete(null, wallet);
    this.fetchWallet(walletId, complete);
  }

  // TODO: remove walletId from signature
  fetchTx(walletId: string, txProposalId: string, cb: (err?: any, tx?: TxProposal) => void, wallet?: Wallet) {
    if (!this.db) return cb();

    this.db.collection(collections.TXS).findOne(
      {
        id: txProposalId,
        walletId
      },
      (err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        return this._completeTxData(walletId, TxProposal.fromObj(result), cb, wallet);
      }
    );
  }

  fetchTxByHash(hash, cb) {
    if (!this.db) return cb();

    this.db.collection(collections.TXS).findOne(
      {
        txid: hash
      },
      (err, result) => {
        if (err) return cb(err);
        if (!result) return cb();

        return this._completeTxData(result.walletId, TxProposal.fromObj(result), cb);
      }
    );
  }

  // Wallet-scoped counterpart to fetchTxByHash, used by the authenticated
  // by-hash API read.
  fetchTxByHashForWallet(walletId: string, hash, cb: (err?: any, tx?: TxProposal) => void, wallet?: Wallet) {
    if (!this.db) return cb();

    this.db.collection(collections.TXS).findOne(
      {
        walletId,
        txid: hash
      },
      (err, result) => {
        if (err) return cb(err);
        if (!result) return cb();

        return this._completeTxData(walletId, TxProposal.fromObj(result), cb, wallet);
      }
    );
  }

  fetchLastTxs(walletId, creatorId, limit, cb) {
    this.db
      .collection(collections.TXS)
      .find(
        {
          walletId,
          creatorId
        },
        {
          limit: limit || 5
        }
      )
      .sort({
        createdOn: -1
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        const txs = _.map(result, tx => {
          return TxProposal.fromObj(tx);
        });
        return cb(null, txs);
      });
  }

  fetchEthPendingTxs(multisigTxpsInfo) {
    return new Promise<TxProposal[]>((resolve, reject) => {
      this.db
        .collection(collections.TXS)
        .find({
          txid: { $in: multisigTxpsInfo.map(txpInfo => txpInfo.transactionHash) }
        })
        .sort({
          createdOn: -1
        })
        .toArray(async (err, result) => {
          if (err) return reject(err);
          if (!result) return reject();
          const multisigTxpsInfoByTransactionHash: any = _.groupBy(multisigTxpsInfo, 'transactionHash');
          const actionsById = {};
          const txs = _.compact(
            _.map(result, tx => {
              if (!tx.multisigContractAddress) {
                return undefined;
              }
              tx.status = 'pending';
              tx.multisigTxId = multisigTxpsInfoByTransactionHash[tx.txid][0].transactionId;
              for (const action of tx.actions) {
                if (_.some(multisigTxpsInfoByTransactionHash[tx.txid], { event: 'ExecutionFailure' })) {
                  action.type = 'failed';
                }
              }
              if (tx.amount === 0) {
                actionsById[tx.multisigTxId] = [...tx.actions, ...(actionsById[tx.multisigTxId] || [])];
                return undefined;
              }
              return TxProposal.fromObj(tx);
            })
          );

          for (const tx of txs as TxProposal[]) {
            if (actionsById[tx.multisigTxId!]) {
              tx.actions = [...tx.actions, ...(actionsById[tx.multisigTxId!] || [])];
            }
          }

          return resolve(txs);
        });
    });
  }

  fetchPendingTxs(walletId, cb, wallet?: Wallet) {
    this.db
      .collection(collections.TXS)
      .find({
        walletId,
        isPending: true
      })
      .sort({
        createdOn: -1
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        const txs = _.map(result, tx => {
          return TxProposal.fromObj(tx);
        });
        return this._completeTxData(walletId, txs, cb, wallet);
      });
  }

  /**
   * fetchTxs. Times are in UNIX EPOCH (seconds)
   *
   * @param walletId
   * @param opts.minTs
   * @param opts.maxTs
   * @param opts.limit
   */
  fetchTxs(walletId, opts, cb, wallet?: Wallet) {
    opts = opts || {};

    const tsFilter: { $gte?: number; $lte?: number } = {};
    if (_.isNumber(opts.minTs)) tsFilter.$gte = opts.minTs;
    if (_.isNumber(opts.maxTs)) tsFilter.$lte = opts.maxTs;

    const filter: { walletId: string; createdOn?: typeof tsFilter } = {
      walletId
    };
    if (!_.isEmpty(tsFilter)) filter.createdOn = tsFilter;

    const mods: { limit?: number } = {};
    if (_.isNumber(opts.limit)) mods.limit = opts.limit;

    this.db
      .collection(collections.TXS)
      .find(filter, mods)
      .sort({
        createdOn: -1
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        const txs = _.map(result, tx => {
          return TxProposal.fromObj(tx);
        });
        return this._completeTxData(walletId, txs, cb, wallet);
      });
  }

  /**
   * fetchBroadcastedTxs. Times are in UNIX EPOCH (seconds)
   *
   * @param walletId
   * @param opts.minTs
   * @param opts.maxTs
   * @param opts.limit
   */
  fetchBroadcastedTxs(walletId, opts, cb, wallet?: Wallet) {
    opts = opts || {};

    const tsFilter: { $gte?: number; $lte?: number } = {};
    if (_.isNumber(opts.minTs)) tsFilter.$gte = opts.minTs;
    if (_.isNumber(opts.maxTs)) tsFilter.$lte = opts.maxTs;

    const filter: {
      walletId: string;
      status: string;
      broadcastedOn?: typeof tsFilter;
    } = {
      walletId,
      status: 'broadcasted'
    };
    if (!_.isEmpty(tsFilter)) filter.broadcastedOn = tsFilter;

    const mods: { limit?: number } = {};
    if (_.isNumber(opts.limit)) mods.limit = opts.limit;

    this.db
      .collection(collections.TXS)
      .find(filter, mods)
      .sort({
        createdOn: -1
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        const txs = _.map(result, tx => {
          return TxProposal.fromObj(tx);
        });
        return this._completeTxData(walletId, txs, cb, wallet);
      });
  }

  /**
   * Retrieves notifications after a specific id or from a given ts (whichever is more recent).
   *
   * @param {String} notificationId
   * @param {Number} minTs
   * @returns {Notification[]} Notifications
   */
  fetchNotifications(walletId, notificationId, minTs, cb) {
    function makeId(timestamp) {
      return _.padStart(timestamp, 14, '0') + _.repeat('0', 4);
    }
    let minId = makeId(minTs);
    if (notificationId) {
      minId = notificationId > minId ? notificationId : minId;
    }

    this.db
      .collection(collections.NOTIFICATIONS)
      .find({
        walletId,
        id: {
          $gt: minId
        }
      })
      .sort({
        id: 1
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        const notifications = _.map(result, notification => {
          return Notification.fromObj(notification);
        });
        return cb(null, notifications);
      });
  }

  // TODO: remove walletId from signature
  storeNotification(walletId, notification, cb) {
    // This should only happens in certain tests.
    if (!this.db) {
      logger.warn('Trying to store a notification with close DB %o', notification);
      return;
    }

    this.db.collection(collections.NOTIFICATIONS).insertOne(
      notification,
      {
        w: 1
      },
      cb
    );
  }

  // TODO: remove walletId from signature
  storeTx(walletId, txp, cb) {
    this.db.collection(collections.TXS).replaceOne(
      {
        id: txp.id,
        walletId
      },
      txp.toObject(),
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  removeTx(walletId, txProposalId, cb) {
    this.db.collection(collections.TXS).deleteOne(
      {
        id: txProposalId,
        walletId
      },
      {
        w: 1
      },
      cb
    );
  }

  removeWallet(walletId, cb) {
    async.parallel(
      [
        next => {
          this.db.collection(collections.WALLETS).deleteOne(
            {
              id: walletId
            },
            next
          );
        },
        next => {
          const otherCollections: string[] = _.without(_.values(collections), collections.WALLETS);
          async.each(
            otherCollections,
            (col, next) => {
              this.db.collection(col).deleteMany(
                {
                  walletId
                },
                next
              );
            },
            next
          );
        }
      ],
      cb
    );
  }

  fetchAddresses(walletId, cb) {
    this.db
      .collection(collections.ADDRESSES)
      .find({
        walletId
      })
      .sort({
        createdOn: 1
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();

        return cb(null, Utils.sortAsc(result.map(Address.fromObj), 'createdOn', 'path'));
      });
  }

  /**
   * A page of the wallet's addresses, in fetchAddresses order (createdOn, then path), reading only the addresses the
   * page needs. noChange and addresses filter the list, then reverse, skip and limit apply in that order.
   *
   * @param walletId
   * @param opts.noChange - leave out change addresses
   * @param opts.addresses - only these addresses
   * @param opts.reverse - newest first
   * @param opts.skip
   * @param opts.limit
   */
  fetchAddressesPage(
    walletId: string,
    opts: { noChange?: boolean; addresses?: string[]; reverse?: boolean; skip?: number; limit?: number },
    cb: (err?: any, addresses?: Address[]) => void
  ) {
    const query: { walletId: string; isChange?: { $in: Array<false | null> }; address?: { $in: string[] } } = { walletId };
    // false, null or missing, the same addresses as !isChange
    if (opts.noChange) query.isChange = { $in: [false, null] };
    if (opts.addresses) query.address = { $in: opts.addresses };
    // skip and limit apply only when positive, and as whole numbers, as slice does
    const skip = opts.skip != null && opts.skip > 0 ? Math.floor(opts.skip) : 0;
    const limit = opts.limit != null && opts.limit > 0 ? Math.floor(opts.limit) : null;
    const collection = this.db.collection(collections.ADDRESSES);

    const page = docs => {
      let addresses = Utils.sortAsc(docs.map(Address.fromObj), 'createdOn', 'path');
      if (opts.reverse) addresses.reverse();
      if (skip) addresses = addresses.slice(skip);
      if (limit !== null) addresses = addresses.slice(0, limit);
      return addresses;
    };
    const readAll = () => collection.find(query).sort({ createdOn: 1 }).toArray((err, docs) => {
      if (err) return cb(err);
      return cb(null, page(docs));
    });

    // filtering by address, or reading without a limit or with one too large for a query limit, reads every matching
    // address
    if (opts.addresses || limit === null || !(limit > 0) || !Number.isSafeInteger(skip + limit + 1)) return readAll();

    // fetchAddresses sorts an address with a missing createdOn last and one with a null createdOn first, but Mongo sorts
    // both first, so a wallet that has either is read whole
    collection.findOne({ walletId, createdOn: null }, { projection: { _id: 1 } }, (err, unordered) => {
      if (err) return cb(err);
      if (unordered) return readAll();

      // The page is within the first skip + limit addresses by createdOn plus any others sharing the last one's
      // createdOn, whatever order addresses created in the same second are in. One more address shows whether there are any.
      const count = skip + limit;
      collection.find(query).sort({ createdOn: opts.reverse ? -1 : 1 }).limit(count + 1).toArray((err, docs) => {
        if (err) return cb(err);
        if (docs.length <= count || docs[count].createdOn !== docs[count - 1].createdOn) {
          return cb(null, page(docs.slice(0, count)));
        }
        collection.find({ ...query, createdOn: docs[count - 1].createdOn }).toArray((err, ties) => {
          if (err) return cb(err);
          const read = new Set(docs.slice(0, count).map(doc => String(doc._id)));
          return cb(null, page([...docs.slice(0, count), ...ties.filter(doc => !read.has(String(doc._id)))]));
        });
      });
    });
  }

  migrateToCashAddr(walletId, cb) {
    const cursor = this.db.collection(collections.ADDRESSES).find({
      walletId
    });

    cursor.on('end', () => {
      console.log(`Migration to cash address of ${walletId} Finished`);
      return this.clearWalletCache(walletId, cb);
    });

    cursor.on('err', err => {
      return cb(err);
    });

    cursor.on('data', doc => {
      cursor.pause();
      let x;
      try {
        x = BCHAddressTranslator.translate(doc.address, 'cashaddr');
      } catch (e) {
        return cb(e);
      }

      this.db.collection(collections.ADDRESSES).updateMany({ _id: doc._id }, { $set: { address: x } });
      cursor.resume();
    });
  }

  fetchUnsyncAddresses(walletId, cb) {
    this._fetchAddressDocuments({ walletId, beRegistered: null }, cb);
  }

  /** Every address of the wallet as it is stored, with its _id, which fetchAddresses leaves out. */
  fetchAddressesToSync(walletId, cb) {
    this._fetchAddressDocuments({ walletId }, cb);
  }

  _fetchAddressDocuments(query, cb) {
    this.db
      .collection(collections.ADDRESSES)
      .find(query)
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        return cb(null, result);
      });
  }

  fetchNewAddresses(walletId, fromTs, cb) {
    this.db
      .collection(collections.ADDRESSES)
      .find({
        walletId,
        createdOn: {
          $gte: fromTs
        }
      })
      .sort({
        createdOn: 1
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        return cb(null, result.map(Address.fromObj));
      });
  }

  storeAddress(address, cb) {
    this.db.collection(collections.ADDRESSES).replaceOne(
      {
        walletId: address.walletId,
        address: address.address
      },
      address,
      {
        w: 1,
        upsert: false
      },
      cb
    );
  }

  /**
   * Marks addresses as sent to bitcore-node.
   * In batches, because MongoDB limits a command to 16 MB. By _id, because with the wallet and its addresses in the filter
   * MongoDB can choose to read the whole wallet for each batch.
   */
  markSyncedAddresses(ids: mongodb.ObjectID[], cb) {
    async.eachSeries(
      _.chunk(ids, Defaults.MARK_SYNCED_ADDRESSES_BATCH_SIZE),
      (batch, next) => {
        this.db.collection(collections.ADDRESSES).updateMany(
          {
            _id: { $in: batch }
          },
          { $set: { beRegistered: true } },
          {
            w: 1,
            upsert: false
          },
          err => next(err)
        );
      },
      cb
    );
  }

  storeWalletRegistration(wallet, cb) {
    this.db.collection(collections.WALLETS).updateOne(
      {
        id: wallet.id
      },
      {
        $set: {
          beRegistered: wallet.beRegistered,
          beAuthPrivateKey2: wallet.beAuthPrivateKey2,
          beAuthPublicKey2: wallet.beAuthPublicKey2
        }
      },
      {
        w: 1,
        upsert: false
      },
      cb
    );
  }

  /**
   * Marks the wallet as not registered with bitcore-node and clears its cache, like deregisterWallet, but leaves its
   * addresses' registration alone. A resync sends every address itself, so a sync running alongside it (e.g. from
   * createAddress) only has to send its own new addresses.
   */
  clearWalletRegistration(walletId, cb) {
    this.db.collection(collections.WALLETS).updateOne(
      {
        id: walletId
      },
      { $set: { beRegistered: null } },
      {
        w: 1,
        upsert: false
      },
      err => {
        if (err) return cb(err);
        this.clearWalletCache(walletId, cb);
      }
    );
  }

  /** Number of addresses the wallet has derived, or null if it has no address manager. */
  async fetchWalletAddressCount(walletId: string): Promise<number | null> {
    const wallet = await this.db.collection(collections.WALLETS).findOne({ id: walletId }, { projection: { addressManager: 1 } });
    const addressManager = wallet?.addressManager;
    return addressManager ? addressManager.receiveAddressIndex + addressManager.changeAddressIndex : null;
  }

  /** Whether any of the wallet's addresses has not been sent to bitcore-node yet. */
  async hasUnsyncedAddresses(walletId: string): Promise<boolean> {
    return !!await this.db.collection(collections.ADDRESSES).findOne({ walletId, beRegistered: null }, { projection: { _id: 1 } });
  }

  deregisterWallet(walletId, cb) {
    this.db.collection(collections.WALLETS).updateOne(
      {
        id: walletId
      },
      { $set: { beRegistered: null } },
      {
        w: 1,
        upsert: false
      },
      () => {
        this.db.collection(collections.ADDRESSES).updateMany(
          {
            walletId
          },
          { $set: { beRegistered: null } },
          {
            w: 1,
            upsert: false
          },
          () => {
            this.clearWalletCache(walletId, cb);
          }
        );
      }
    );
  }

  storeAddressAndWallet(wallet, addresses, cb) {
    const clonedAddresses = ([] as Address[]).concat(addresses);
    if (!addresses || !clonedAddresses.length) return cb();
    let duplicate;

    this.db.collection(collections.ADDRESSES).insertMany(
      clonedAddresses,
      {
        w: 1
      },
      err => {
        // duplicate address?
        if (err) {
          if (!err.toString().match(/E11000/)) {
            return cb(err);
          } else {
            // just return it
            duplicate = true;
            logger.warn('Found duplicate address: ' + clonedAddresses.map(a => a.address).join(','));
          }
        }
        this.storeWallet(wallet, err => {
          return cb(err, duplicate);
        });
      }
    );
  }

  fetchAddressByWalletId(walletId, address, cb) {
    this.db.collection(collections.ADDRESSES).findOne(
      {
        walletId,
        address
      },
      (err, result) => {
        if (err) return cb(err);
        if (!result) return cb();

        return cb(null, Address.fromObj(result));
      }
    );
  }

  fetchAddressesByWalletId(walletId, addresses, cb) {
    this.db
      .collection(collections.ADDRESSES)
      .find(
        {
          walletId,
          address: { $in: addresses }
        },
        {}
      )
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        return cb(null, result);
      });
  }

  fetchAddressByChain(chain, address, cb) {
    if (!this.db) return cb();

    this.db
      .collection(collections.ADDRESSES)
      .find({
        address
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result || _.isEmpty(result)) return cb();
        if (result.length > 1) {
          result = _.find(result, address => {
            return chain == (address.chain || address.coin || 'btc');
          });
        } else {
          result = _.head(result);
        }
        if (!result) return cb();

        return cb(null, Address.fromObj(result));
      });
  }

  fetchPreferences<T extends Preferences | Preferences[]>(walletId: string, copayerId: string | null, cb: (err?: any, preferences?: T) => void) {
    this.db
      .collection(collections.PREFERENCES)
      .find({
        walletId
      })
      .toArray((err, result) => {
        if (err) return cb(err);

        if (copayerId) {
          result = _.find(result, {
            copayerId
          });
        }
        if (!result) return cb();

        const preferences = _.map(([] as unknown[]).concat(result), r => {
          return Preferences.fromObj(r);
        });
        if (copayerId) {
          return cb(null, preferences[0] as T);
        } else {
          return cb(null, preferences as T);
        }
      });
  }

  storePreferences(preferences, cb) {
    this.db.collection(collections.PREFERENCES).replaceOne(
      {
        walletId: preferences.walletId,
        copayerId: preferences.copayerId
      },
      preferences,
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  storeEmail(email, cb) {
    this.db.collection(collections.EMAIL_QUEUE).replaceOne(
      {
        id: email.id
      },
      email,
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  fetchUnsentEmails(cb) {
    this.db
      .collection(collections.EMAIL_QUEUE)
      .find({
        status: 'fail'
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result || _.isEmpty(result)) return cb(null, []);

        const emails = _.map(result, x => {
          return Email.fromObj(x);
        });

        return cb(null, emails);
      });
  }

  fetchEmailByNotification(notificationId: string | number, cb: (err?: any, email?: Email) => void) {
    this.db.collection(collections.EMAIL_QUEUE).findOne(
      {
        notificationId
      },
      (err, result) => {
        if (err) return cb(err);
        if (!result) return cb();

        return cb(null, Email.fromObj(result));
      }
    );
  }

  getTxHistoryCacheStatusV8(walletId, cb) {
    this.db.collection(collections.CACHE).findOne(
      {
        walletId,
        type: 'historyCacheStatusV8',
        key: null
      },
      (err, result) => {
        if (err) return cb(err);
        if (!result)
          return cb(null, {
            tipId: null,
            tipIndex: null
          });

        return cb(null, {
          updatedOn: result.updatedOn,
          updatedHeight: result.updatedHeight,
          tipIndex: result.tipIndex,
          tipTxId: result.tipTxId,
          tipHeight: result.tipHeight
        });
      }
    );
  }

  getWalletAddressChecked(walletId, cb) {
    this.db.collection(collections.CACHE).findOne(
      {
        walletId,
        type: 'addressChecked',
        key: null
      },
      (err, result) => {
        if (err || !result) return cb(err);
        return cb(null, { totalAddresses: result.totalAddresses, nextCheckOn: result.nextCheckOn });
      }
    );
  }

  setWalletAddressChecked(walletId, totalAddresses, nextCheckOn, cb) {
    this.db.collection(collections.CACHE).replaceOne(
      {
        walletId,
        type: 'addressChecked',
        key: null
      },
      {
        walletId,
        type: 'addressChecked',
        key: null,
        totalAddresses,
        nextCheckOn
      },
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  /**
   * Marks a resync as started. The mark is not in the cache, which can be cleared at any time, nor in the wallet's
   * document, which storeWallet replaces with a copy that was read earlier.
   * It holds when to try again if the resync does not finish, so a check that ends meanwhile can't change that.
   * Resolves to false, without changing anything, if the mark is not the previous one (null for none) anymore.
   */
  async setWalletResyncPending(walletId: string, owner: string, retryOn: number, previous: IWalletResync | null): Promise<boolean> {
    const collection = this.db.collection(collections.WALLET_RESYNCS);
    if (previous) {
      const { owner: previousOwner, retryOn: previousRetryOn } = previous;
      const result = await collection
        .updateOne({ walletId, owner: previousOwner, retryOn: previousRetryOn }, { $set: { owner, retryOn } }, { w: 1 });
      return result.matchedCount === 1;
    }
    try {
      const result = await collection.updateOne({ walletId }, { $setOnInsert: { owner, retryOn } }, { w: 1, upsert: true });
      return result.upsertedCount === 1;
    } catch (err: any) {
      if (isDuplicateKeyError(err)) return false; // another one was inserted at the same time
      throw err;
    }
  }

  /** The mark of a resync of the wallet that started and did not finish, if there is one. */
  async getWalletResyncPending(walletId: string): Promise<IWalletResync | null> {
    return this.db.collection(collections.WALLET_RESYNCS).findOne({ walletId }, { projection: { _id: 0, owner: 1, retryOn: 1 } });
  }

  /** Sets when to try the resync again, unless another one started since. */
  async setWalletResyncRetry(walletId: string, owner: string, retryOn: number): Promise<void> {
    await this.db.collection(collections.WALLET_RESYNCS).updateOne({ walletId, owner }, { $set: { retryOn } }, { w: 1 });
  }

  /** Only for when every address of the wallet was sent to bitcore-node. Keeps the mark if another resync started since. */
  async clearWalletResyncPending(walletId: string, owner: string): Promise<void> {
    await this.db.collection(collections.WALLET_RESYNCS).deleteOne({ walletId, owner }, { w: 1 });
  }

  /** Sets when the wallet's next full address check may run (ms). The checked address count is left as it was. */
  setWalletNextCheck(walletId, nextCheckOn, cb) {
    this.db.collection(collections.CACHE).updateOne(
      {
        walletId,
        type: 'addressChecked',
        key: null
      },
      { $set: { nextCheckOn } },
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  // Since cache TX are "hard confirmed" skip, and limit
  // should be reliable to query the database.
  //
  //
  // skip=0 -> Latest TX of the wallet. (heights heigth, -1 doest not count because this
  // are confirmed TXs).
  //
  // In a query, tipIndex - skip - limit would be the oldest tx to be queried.

  getTxHistoryCacheV8(walletId, skip, limit, cb) {
    $.checkArgument(skip >= 0);
    $.checkArgument(limit >= 0);

    this.getTxHistoryCacheStatusV8(walletId, (err, cacheStatus) => {
      if (err) return cb(err);

      if (_.isNull(cacheStatus.tipId)) return cb(null, []);
      // console.log('Cache status in GET:', cacheStatus); //TODO

      let firstPosition = cacheStatus.tipIndex - skip - limit + 1;
      const lastPosition = cacheStatus.tipIndex - skip + 1;

      if (firstPosition < 0) firstPosition = 0;
      if (lastPosition <= 0) return cb(null, []);

      // console.log('[storage.js.750:first/lastPosition:]',firstPosition + '/'+lastPosition); //TODO

      this.db
        .collection(collections.CACHE)
        .find({
          walletId,
          type: 'historyCacheV8',
          key: {
            $gte: firstPosition,
            $lt: lastPosition
          }
        })
        .sort({
          key: -1
        })
        .toArray((err, result) => {
          if (err) return cb(err);
          if (!result) return cb();
          const txs = _.map(result, 'tx');
          return cb(null, txs);
        });
    });
  }

  clearWalletCache(walletId, cb) {
    this.db.collection(collections.CACHE).deleteMany(
      {
        walletId
      },
      {},
      cb
    );
  }

  /*
   * This represent a ongoing query stream from a Wallet client
   */
  storeTxHistoryStreamV8(walletId, streamKey, items, cb) {
    // only 1 per wallet is allowed
    this.db.collection(collections.CACHE).replaceOne(
      {
        walletId,
        type: 'historyStream',
        key: null
      },
      {
        walletId,
        type: 'historyStream',
        key: null,
        streamKey,
        items
      },
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  clearTxHistoryStreamV8(walletId, cb) {
    this.db.collection(collections.CACHE).deleteMany(
      {
        walletId,
        type: 'historyStream',
        key: null
      },
      {},
      cb
    );
  }

  getTxHistoryStreamV8(walletId, cb) {
    this.db.collection(collections.CACHE).findOne(
      {
        walletId,
        type: 'historyStream',
        key: null
      },
      (err, result) => {
        if (err || !result) return cb(err);
        return cb(null, result);
      }
    );
  }

  /*
   * @param {string} [opts.walletId] - The wallet id to use as current wallet
   * @param {tipIndex} [integer] - Last tx index of the current cache
   * @param {array} [items] - The items (transactions) to store
   * @param {updateHeight} [integer] - The blockchain height up to which the transactions where queried, with CONFIRMATIONS_TO_START_CACHING subtracted.
   *
   *
   */
  storeTxHistoryCacheV8(walletId, tipIndex, items, updateHeight, cb) {
    let index = _.isNull(tipIndex) ? 0 : tipIndex + 1;
    let pos;

    // `items` must be ordeder: first item [0]: most recent.
    //
    // In cache:
    // pos = 0; oldest one.
    // pos = tipIndex (item[0] => most recent).

    _.each(items.reverse(), item => {
      item.position = index++;
    });
    async.each(
      items,
      (item: { position?: number; code: string; value: string }, next) => {
        pos = item.position;
        delete item.position;
        // console.log('STORING [storage.js.804:at:]',pos, item.blockheight);
        this.db.collection(collections.CACHE).insertOne(
          {
            walletId,
            type: 'historyCacheV8',
            key: pos,
            tx: item
          },
          next
        );
      },
      err => {
        if (err) return cb(err);

        interface CacheItem {
          txid?: string;
          blockheight?: number;
        }
        const first: CacheItem = _.first(items);
        const last: CacheItem = _.last(items);

        try {
          $.checkState(last.txid, 'Failed state: missing txid in tx to be cached at <storeHistoryCacheV8()>');
          $.checkState(
            last.blockheight,
            'Failed state: missing blockheight in tx to be cached at <storeHistoryCacheV8()>'
          );
          $.checkState(
            first.blockheight,
            'Failed state: missing blockheight in tx to be cached at <storeHistoryCacheV8()>'
          );
          $.checkState(
            last.blockheight! >= 0,
            'Failed state: blockheight <=0 om tx to be cached at <storeHistoryCacheV8()>'
          );

          // note there is a .reverse before.
          $.checkState(
            first.blockheight! <= last.blockheight!,
            'Failed state: tx to be cached are in wrong order (lastest should be first)'
          );
        } catch (e) {
          return cb(e);
        }

        logger.debug(`Cache Last Item: ${last.txid} blockh: ${last.blockheight} updatedh: ${updateHeight}`);
        this.db.collection(collections.CACHE).replaceOne(
          {
            walletId,
            type: 'historyCacheStatusV8',
            key: null
          },
          {
            walletId,
            type: 'historyCacheStatusV8',
            key: null,
            updatedOn: Date.now(),
            updatedHeight: updateHeight,
            tipIndex: pos,
            tipTxId: last.txid,
            tipHeight: last.blockheight
          },
          {
            w: 1,
            upsert: true
          },
          cb
        );
      }
    );
  }

  storeFiatRate(coin, rates, cb) {
    const now = Date.now();
    async.each(
      rates,
      (rate: { code: string; value: string }, next) => {
        const i = {
          ts: now,
          coin,
          code: rate.code,
          value: rate.value
        };
        this.db.collection(collections.FIAT_RATES2).insertOne(
          i,
          {
            w: 1
          },
          next
        );
      },
      cb
    );
  }

  fetchFiatRate(coin, code, ts, cb) {
    this.db
      .collection(collections.FIAT_RATES2)
      .find({
        coin,
        code,
        ts: {
          $lte: ts
        }
      })
      .sort({
        ts: -1
      })
      .limit(1)
      .toArray((err, result) => {
        if (err || _.isEmpty(result)) return cb(err);
        return cb(null, result[0]);
      });
  }

  fetchHistoricalRates(coin, code, ts, cb) {
    this.db
      .collection(collections.FIAT_RATES2)
      .find({
        coin,
        code,
        ts: {
          $gte: ts
        }
      })
      .sort({
        ts: -1
      })
      .toArray((err, result) => {
        if (err || _.isEmpty(result)) return cb(err);
        return cb(null, result);
      });
  }

  fetchTxNote(walletId, txid, cb: (err?: any, note?: TxNote) => void, wallet?: Wallet) {
    this.db.collection(collections.TX_NOTES).findOne(
      {
        walletId,
        txid
      },
      (err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        return this._completeTxNotesData(walletId, TxNote.fromObj(result), cb, wallet);
      }
    );
  }

  // TODO: should be done client-side
  // Callers that already have the wallet pass it, to save reading it again
  _completeTxNotesData(walletId, notes: TxNote | TxNote[], cb: (err?: any, notes?: TxNote | TxNote[]) => void, wallet?: Wallet) {
    const complete = (err, wallet: Wallet) => {
      if (err) return cb(err);
      for (const note of ([] as TxNote[]).concat(notes) as TxNote[]) {
        note.editedByName = wallet.getCopayer(note.editedBy)!.name;
      }
      return cb(null, notes);
    };
    if (wallet) return complete(null, wallet);
    this.fetchWallet(walletId, complete);
  }

  /**
   * fetchTxNotes. Times are in UNIX EPOCH (seconds)
   *
   * @param walletId
   * @param opts.minTs
   */
  fetchTxNotes(walletId, opts, cb, wallet?: Wallet) {
    const filter: { walletId: string; editedOn?: { $gte: number } } = {
      walletId
    };
    if (_.isNumber(opts.minTs))
      filter.editedOn = {
        $gte: opts.minTs
      };
    this.db
      .collection(collections.TX_NOTES)
      .find(filter)
      .toArray((err, result) => {
        if (err) return cb(err);
        const notes = _.compact(
          _.map(result, note => {
            return TxNote.fromObj(note);
          })
        );
        return this._completeTxNotesData(walletId, notes, cb, wallet);
      });
  }

  storeTxNote(txNote, cb) {
    this.db.collection(collections.TX_NOTES).replaceOne(
      {
        txid: txNote.txid,
        walletId: txNote.walletId
      },
      txNote.toObject(),
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  getSession(copayerId, cb) {
    this.db.collection(collections.SESSIONS).findOne(
      {
        copayerId
      },
      (err, result) => {
        if (err || !result) return cb(err);
        return cb(null, Session.fromObj(result));
      }
    );
  }

  storeSession(session, cb) {
    this.db.collection(collections.SESSIONS).replaceOne(
      {
        copayerId: session.copayerId
      },
      session.toObject(),
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  fetchPushNotificationSubs(copayerId, cb) {
    this.db
      .collection(collections.PUSH_NOTIFICATION_SUBS)
      .find({
        copayerId
      })
      .toArray((err, result) => {
        if (err) return cb(err);

        if (!result) return cb();

        const tokens = _.map(([] as unknown[]).concat(result), r => {
          return PushNotificationSub.fromObj(r);
        });
        return cb(null, tokens);
      });
  }

  fetchLatestPushNotificationSubs(cb) {
    const fromDate = new Date().getTime() - Defaults.PUSH_NOTIFICATION_SUBS_TIME;
    this.db
      .collection(collections.PUSH_NOTIFICATION_SUBS)
      .find({
        _id: {
          $gte: new ObjectID(objectIdDate(fromDate))
        }
      })
      .sort({ _id: -1 })
      .toArray((err, result) => {
        if (err) return cb(err);

        if (!result) return cb();

        const tokens = _.map(([] as unknown[]).concat(result), r => {
          return PushNotificationSub.fromObj(r);
        });
        return cb(null, tokens);
      });
  }

  storePushNotificationSub(pushNotificationSub, cb) {
    this.db.collection(collections.PUSH_NOTIFICATION_SUBS).replaceOne(
      {
        copayerId: pushNotificationSub.copayerId,
        token: pushNotificationSub.token
      },
      pushNotificationSub,
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  removePushNotificationSub(copayerId, token, cb) {
    this.db.collection(collections.PUSH_NOTIFICATION_SUBS).deleteMany(
      {
        copayerId,
        token
      },
      {
        w: 1
      },
      cb
    );
  }

  storePushNotificationBrazeSub(pushNotificationSub, cb) {
    this.db.collection(collections.PUSH_NOTIFICATION_SUBS).replaceOne(
      {
        copayerId: pushNotificationSub.copayerId,
        externalUserId: pushNotificationSub.externalUserId
      },
      pushNotificationSub,
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  removePushNotificationBrazeSub(copayerId, externalUserId, cb) {
    this.db.collection(collections.PUSH_NOTIFICATION_SUBS).deleteMany(
      {
        copayerId,
        externalUserId
      },
      {
        w: 1
      },
      cb
    );
  }

  streamActiveTxConfirmationSubs(copayerId: string | null, txids: string[]) {
    // This should only happens in certain tests.
    if (!this.db) {
      logger.warn('Trying to fetch notifications with closed DB');
      return;
    }

    const filter: { isActive: boolean; txid: { $in: string[] }; copayerId?: string } = {
      isActive: true,
      txid: { $in: txids }
    };

    if (copayerId) filter.copayerId = copayerId;

    return this.db
      .collection(collections.TX_CONFIRMATION_SUBS)
      .find(filter)
      .addCursorFlag('noCursorTimeout', true);
  }

  fetchActiveTxConfirmationSubsByChain(chain: string, network: string, minCreatedOn: number, cb) {
    this.db
      .collection(collections.TX_CONFIRMATION_SUBS)
      .find({ isActive: true, chain, network, createdOn: { $gte: minCreatedOn } })
      .toArray(cb);
  }

  deactivateTxConfirmationSub(copayerId: string, txid: string, cb) {
    this.db.collection(collections.TX_CONFIRMATION_SUBS).updateOne(
      { copayerId, txid, isActive: true },
      { $set: { isActive: false } },
      { w: 1 },
      (err, result) => {
        if (err) return cb(err);
        return cb(null, result.modifiedCount > 0);
      }
    );
  }

  storeTxConfirmationSub(txConfirmationSub, cb) {
    this.db.collection(collections.TX_CONFIRMATION_SUBS).replaceOne(
      {
        copayerId: txConfirmationSub.copayerId,
        txid: txConfirmationSub.txid
      },
      txConfirmationSub,
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  removeTxConfirmationSub(copayerId, txid, cb) {
    this.db.collection(collections.TX_CONFIRMATION_SUBS).deleteMany(
      {
        copayerId,
        txid
      },
      {
        w: 1
      },
      cb
    );
  }

  _dump(cb, fn) {
    fn = fn || console.log;
    cb = cb || function() {};

    this.db.collections((err, collections) => {
      if (err) return cb(err);
      async.eachSeries(
        collections,
        (col: any, next) => {
          col.find().toArray((err, items) => {
            fn('--------', col.s.name);
            fn(items);
            fn('------------------------------------------------------------------\n\n');
            next(err);
          });
        },
        cb
      );
    });
  }

  // key: 'feeLevel' + JSON.stringify(opts);
  // duration: FEE_LEVEL_DURATION
  //

  checkAndUseGlobalCache(key, duration, cb) {
    const now = Date.now();
    this.db.collection(collections.CACHE).findOne(
      {
        key,
        walletId: null,
        type: null
      },
      (err, ret) => {
        if (err) return cb(err);
        if (!ret) return cb();
        const validFor = ret.ts + duration - now;

        // always return the value as a 3 param anyways.
        return cb(null, validFor > 0 ? ret.result : null, ret.result);
      }
    );
  }

  storeGlobalCache(key, values, cb) {
    const now = Date.now();
    this.db.collection(collections.CACHE).updateOne(
      {
        key,
        walletId: null,
        type: null
      },
      {
        $set: {
          ts: now,
          result: values
        }
      },
      {
        w: 1,
        upsert: true
      },
      cb
    );
  }

  clearGlobalCache(key, cb) {
    this.db.collection(collections.CACHE).deleteMany(
      {
        key,
        walletId: null,
        type: null
      },
      {
        w: 1
      },
      cb
    );
  }

  walletCheck = async params => {
    const { walletId } = params;

    return new Promise((resolve, reject) => {
      const addressStream = this.db.collection(collections.ADDRESSES).find({ walletId }).project({ _id: 0, address: 1 });
      let sum = 0;
      let lastAddress;
      addressStream.on('data', walletAddress => {
        if (walletAddress.address) {
          lastAddress = walletAddress.address.replace(/:.*$/, '');
          const addressSum = Buffer.from(lastAddress).reduce((tot, cur) => (tot + cur) % Number.MAX_SAFE_INTEGER);
          sum = (sum + addressSum) % Number.MAX_SAFE_INTEGER;
        }
      });
      addressStream.on('error', reject);
      addressStream.on('end', () => {
        resolve({ lastAddress, sum });
      });
    });
  };

  acquireLock(key: string, owner: string, expireTs: number, cb) {
    this.db.collection(collections.LOCKS).insertOne(
      {
        _id: key,
        owner,
        expireOn: expireTs
      },
      {},
      cb
    );
  }

  /** Releases the lock, unless it expired and someone else has it now. */
  releaseLock(key: string, owner: string, cb) {
    this.db.collection(collections.LOCKS).deleteOne(
      {
        _id: key,
        owner
      },
      {},
      cb
    );
  }

  /** Never shortens the lock, so calls can overlap. Resolves to whether the owner still had it. */
  async extendLock(key: string, owner: string, expireTs: number): Promise<boolean> {
    const result = await this.db.collection(collections.LOCKS).updateOne({ _id: key, owner }, { $max: { expireOn: expireTs } }, { w: 1 });
    return result.matchedCount === 1;
  }

  clearExpiredLock(key: string, cb) {
    // In one operation, so it can't remove a lock that was extended or taken by someone else meanwhile
    this.db.collection(collections.LOCKS).deleteOne(
      {
        _id: key,
        expireOn: { $lt: Date.now() }
      },
      {},
      (err, result) => {
        if (err) return cb(err);
        if (result.deletedCount) logger.info('Released expired lock : ' + key);
        return cb();
      }
    );
  }

  fetchTestingAdverts(cb) {
    this.db
      .collection(collections.ADVERTISEMENTS)
      .find({
        isTesting: true
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        return cb(null, result.map(Advertisement.fromObj));
      });
  }

  fetchActiveAdverts(cb) {
    this.db
      .collection(collections.ADVERTISEMENTS)
      .find({
        isAdActive: true
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        return cb(null, result.map(Advertisement.fromObj));
      });
  }

  fetchAdvertsByCountry(country, cb) {
    this.db
      .collection(collections.ADVERTISEMENTS)
      .find({
        country
      })
      .toArray((err, result) => {
        if (err) return cb(err);
        if (!result) return cb();
        return cb(null, result.map(Advertisement.fromObj));
      });
  }

  fetchAllAdverts(_cb) {
    this.db.collection(collections.ADVERTISEMENTS).find({});
  }

  removeAdvert(adId, cb) {
    this.db.collection(collections.ADVERTISEMENTS).deleteOne(
      {
        advertisementId: adId
      },
      {
        w: 1
      },
      cb
    );
  }

  storeAdvert(advert, cb) {
    this.db.collection(collections.ADVERTISEMENTS).updateOne(
      {
        advertisementId: advert.advertisementId
      },
      { $set: advert },
      {
        upsert: true
      },
      cb
    );
  }

  fetchAdvert(adId, cb) {
    this.db.collection(collections.ADVERTISEMENTS).findOne(
      {
        advertisementId: adId
      },
      (err, result) => {
        if (err) return cb(err);
        if (!result) return cb();

        return cb(null, Advertisement.fromObj(result));
      }
    );
  }

  activateAdvert(adId, cb) {
    this.db.collection(collections.ADVERTISEMENTS).updateOne(
      {
        advertisementId: adId
      },
      { $set: { isAdActive: true, isTesting: false } },
      {
        upsert: true
      },
      cb
    );
  }

  deactivateAdvert(adId, cb) {
    this.db.collection(collections.ADVERTISEMENTS).updateOne(
      {
        advertisementId: adId
      },
      {
        $set: { isAdActive: false, isTesting: true }
      },
      {
        upsert: true
      },
      cb
    );
  }

  async fetchTssKeyGenSession({ id }: { id: string }) {
    const doc = await this.db.collection(collections.TSS_KEYGEN).findOne({ id });
    if (!doc) {
      return null;
    }
    return TssKeyGenModel.fromObj(doc);
  }

  async storeTssKeyGenSession({ doc }: { doc: TssKeyGenModel }) {
    return this.db.collection(collections.TSS_KEYGEN).insertOne(doc);
  }

  async storeTssKeyGenAuthPublicKey({ id, partyId, authPublicKey, __v }: { id: string; partyId: number; authPublicKey: string; __v: number }) {
    const result = await this.db.collection(collections.TSS_KEYGEN).updateOne(
      { id, __v },
      {
        $set: {
          [`authPublicKeys.${partyId}`]: authPublicKey
        },
        $inc: {
          __v: 1
        }
      },
      { upsert: false }
    );
    if (!result.matchedCount) {
      if ((await this.db.collection(collections.TSS_KEYGEN).countDocuments({ id })) === 0) {
        throw new Error('MONGO_DOC_NOT_FOUND: No document found for id ' + id);
      }
      throw new Error('MONGO_DOC_OUTDATED: No document found for version ' + __v);
    }
    return result;
  }

  async storeTssKeyGenParticipant({ id, partyId, copayerId, __v }: { id: string; partyId: number; copayerId: string; __v: number }) {
    const result = await this.db.collection(collections.TSS_KEYGEN).updateOne(
      { id, __v },
      {
        $set: {
          [`participants.${partyId}`]: copayerId
        },
        $inc: {
          __v: 1
        }
      },
      { upsert: false }
    );
    if (!result.matchedCount) {
      if ((await this.db.collection(collections.TSS_KEYGEN).countDocuments({ id })) === 0) {
        throw new Error('MONGO_DOC_NOT_FOUND: No document found for id ' + id);
      }
      throw new Error('MONGO_DOC_OUTDATED: No document found for version ' + __v);
    }
    return result;
  }

  async storeTssKeyGenMessage({ id, message, __v }: { id: string; message: ITssKeyMessageObject; __v: number }) {
    const result = await this.db.collection(collections.TSS_KEYGEN).updateOne(
      { id, __v },
      {
        $push: {
          [`rounds.${message.round}`]: {
            fromPartyId: message.partyId,
            messages: message
          }
        },
        $inc: {
          __v: 1
        }
      },
      { upsert: false }
    );
    if (!result.matchedCount) {
      if ((await this.db.collection(collections.TSS_KEYGEN).countDocuments({ id })) === 0) {
        throw new Error('MONGO_DOC_NOT_FOUND: No document found for id ' + id);
      }
      throw new Error('MONGO_DOC_OUTDATED: No document found for version ' + __v);
    }
    return result;
  }

  async storeTssKeySharedPubKey({ id, publicKey }: { id: string; publicKey: string }) {
    return this.db.collection(collections.TSS_KEYGEN).updateOne(
      { id },
      {
        $set: {
          sharedPublicKey: publicKey
        }
      },
      { upsert: false }
    );
  }

  async storeTssKeyShare({ id, partyId, encryptedKeyChain }: { id: string; partyId: number; encryptedKeyChain: string }) {
    return this.db.collection(collections.TSS_KEYGEN).updateOne(
      { id },
      {
        $set: {
          [`keyShares.${partyId}`]: encryptedKeyChain
        }
      },
      { upsert: false }
    );
  }

  /**
   * Use only for legacy (< v1.3) clients, where bwsJoinSecrets was not available.
   * @deprecated Use storeTssKeyBwsJoinSecrets instead.
   */
  async storeTssKeyBwsJoinSecret({ id, secret }: { id: string; secret: string }) {
    return this.db.collection(collections.TSS_KEYGEN).updateOne({
      id
    },
    {
      $set: {
        bwsJoinSecret: secret
      }
    },
    { upsert: false });
  }

  async storeTssKeyBwsJoinSecrets(params: { id: string; chain: string; network: string; secrets: { [partyId: number]: string } }) {
    const { id, chain, network, secrets } = params;
    const _chain = chain.toLowerCase();
    const _network = network.toLowerCase();
    return this.db.collection(collections.TSS_KEYGEN).updateOne({
      id
    },
    {
      $set: {
        [`bwsJoinSecrets.${_chain}:${_network}`]: secrets
      }
    },
    { upsert: false });
  }

  async fetchTssSigSession({ id }: { id: string }) {
    const doc = await this.db.collection(collections.TSS_SIGN).findOne({ id });
    if (!doc) {
      return null;
    }
    return TssSigGenModel.fromObj(doc);
  }

  async storeTssSigSession({ doc }: { doc: TssSigGenModel }) {
    return this.db.collection(collections.TSS_SIGN).insertOne(doc);
  }

  /**
   * Store a round message, and with `newParticipant` add its sender to the session's participants in the same write.
   * Fails with MONGO_DOC_OUTDATED if the session is no longer at version `__v`.
   */
  async storeTssSigMessage({ id, message, __v, newParticipant }: {
    id: string;
    message: ITssSigMessageObject;
    __v: number;
    newParticipant?: { partyId: number; copayerId: string };
  }) {
    const result = await this.db.collection(collections.TSS_SIGN).updateOne(
      { id, __v },
      {
        $push: {
          [`rounds.${message.round}`]: {
            fromPartyId: message.partyId,
            messages: message
          },
          ...(newParticipant && { participants: { partyId: newParticipant.partyId, copayerId: newParticipant.copayerId } })
        },
        $inc: {
          __v: 1
        }
      },
      { upsert: false }
    );
    if (!result.matchedCount) {
      if ((await this.db.collection(collections.TSS_SIGN).countDocuments({ id })) === 0) {
        throw new Error('MONGO_DOC_NOT_FOUND: No document found for id ' + id);
      }
      throw new Error('MONGO_DOC_OUTDATED: No document found for version ' + __v);
    }
    return result;
  }

  async storeTssSignature({ id, signature }: { id: string; signature: ITssSigMessageObject['signature'] }) {
    return this.db.collection(collections.TSS_SIGN).updateOne(
      { id, $or: [{ signature: null }, { signature: { $exists: false } }] },
      {
        $set: {
          signature
        }
      },
      { upsert: false }
    );
  }

  async removeTssSigSession({ id }: { id: string }) {
    return this.db.collection(collections.TSS_SIGN).deleteOne({ id }, { w: 1 });
  }

  /**
   * Persists a webhook delivery keyed by (partner, env, eventName, externalId,
   * deliveryVersion) so retried deliveries are idempotent: a duplicate insert
   * (same _id) is detected via the unique key violation (E11000) and the
   * previously stored event is returned instead of throwing.
   */
  async storeOnrampWebhookEvent({ event }: {
    event: IOnrampWebhookEvent;
  }): Promise<IStoreOnrampWebhookEventResult> {
    if (!this.db) throw new Error('Storage not ready');

    const eventName = requireOnrampValue(event.eventName, 'eventName');
    const deliveryVersion = requireOnrampValue(event.deliveryVersion ?? event.status, 'deliveryVersion');
    const id = onrampDocumentId('onramp-webhook', [
      { name: 'provider', value: event.partner },
      { name: 'env', value: event.env },
      { name: 'eventName', value: eventName },
      { name: 'transactionId', value: event.externalId },
      { name: 'deliveryVersion', value: deliveryVersion }
    ]);
    const receivedAt = Number.isFinite(event.receivedAt) ? event.receivedAt : Date.now();
    const storedEvent: IStoredOnrampWebhookEvent = {
      _id: id,
      partner: event.partner,
      externalId: event.externalId,
      status: event.status,
      eventName,
      receivedAt,
      expiresAt: new Date(receivedAt + ONRAMP_WEBHOOK_EVENT_RETENTION_MS),
      env: event.env,
      ...(event.createdAt !== undefined && { createdAt: event.createdAt }),
      ...(event.updatedAt !== undefined && { updatedAt: event.updatedAt }),
      ...(event.externalTransactionId !== undefined && { externalTransactionId: event.externalTransactionId }),
      ...(event.fiatAmount !== undefined && { fiatAmount: event.fiatAmount }),
      ...(event.fiatCurrency !== undefined && { fiatCurrency: event.fiatCurrency }),
      ...(event.cryptoAmount !== undefined && { cryptoAmount: event.cryptoAmount }),
      ...(event.cryptoCurrency !== undefined && { cryptoCurrency: event.cryptoCurrency }),
      ...(event.paymentMethod !== undefined && { paymentMethod: event.paymentMethod }),
      ...(event.walletAddress !== undefined && { walletAddress: event.walletAddress }),
      ...(event.walletAddressTag !== undefined && { walletAddressTag: event.walletAddressTag }),
      ...(event.userId !== undefined && { userId: event.userId }),
      ...(event.isEmbedded !== undefined && { isEmbedded: event.isEmbedded })
    };

    // The stale check runs before the insert: once the delivery is stored, its
    // retry counts as a duplicate, so nothing may fail after the insert.
    let isStale = false;
    if (storedEvent.updatedAt) {
      const newer = await this.db.collection(collections.ONRAMP_WEBHOOK_EVENTS).findOne(
        {
          partner: event.partner,
          env: event.env,
          externalId: event.externalId,
          _id: { $ne: id },
          updatedAt: { $gt: storedEvent.updatedAt }
        },
        { projection: { _id: 1 } }
      );
      isStale = !!newer;
    }

    try {
      await this.db.collection(collections.ONRAMP_WEBHOOK_EVENTS).insertOne(storedEvent);
      return { inserted: true, id, event: storedEvent, isStale };
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      const existing = await this.db.collection(collections.ONRAMP_WEBHOOK_EVENTS).findOne({ _id: id });
      if (!existing) throw err;
      return { inserted: false, id, event: existing as IStoredOnrampWebhookEvent, isStale: false };
    }
  }

}
