import util from 'util';
import {
  BitcoreLib as Bitcore,
  BitcoreLibCash as BitcoreCash,
  BitcoreLibDoge as BitcoreDoge,
  BitcoreLibLtc as BitcoreLtc,
  Utils as CWCUtils,
  Validation,
} from '@bitpay-labs/crypto-wallet-core';
import * as async from 'async';
import EmailValidator from 'email-validator';
import * as _ from 'lodash';
import Moralis from 'moralis';
import { singleton } from 'preconditions';
import _request from 'request';
import 'source-map-support/register';
import { v4 as uuidv4 } from 'uuid';
import { version } from '../../package.json';
import config from '../config';
import { serverMessages as deprecatedServerMessage } from '../deprecated-serverMessages';
import { BanxaService } from '../externalservices/banxa';
import { ChangellyService } from '../externalservices/changelly';
import { CoinGeckoService } from '../externalservices/coingecko';
import { MoonpayService } from '../externalservices/moonpay';
import { MoonpaySwapService } from '../externalservices/moonpaySwap';
import { OneInchService } from '../externalservices/oneInch';
import { RampService } from '../externalservices/ramp';
import { SardineService } from '../externalservices/sardine';
import { SimplexService } from '../externalservices/simplex';
import { ThorswapService } from '../externalservices/thorswap';
import { TransakService } from '../externalservices/transak';
import { serverMessages } from '../serverMessages';
import { BCHAddressTranslator } from './bchaddresstranslator';
import { BlockChainExplorer } from './blockchainexplorer';
import { V8 } from './blockchainexplorers/v8';
import { ChainService } from './chain/index';
import { Common } from './common';
import { ClientError } from './errors/clienterror';
import { Errors } from './errors/errordefinitions';
import { FiatRateService } from './fiatrateservice';
import { Lock } from './lock';
import logger from './logger';
import { MessageBroker } from './messagebroker';
import {
  Address,
  Advertisement,
  Copayer,
  INotification,
  ITxProposal,
  IWallet,
  Notification,
  Preferences,
  PushNotificationSub,
  Session,
  TxConfirmationSub,
  TxNote,
  TxProposal,
  Wallet
} from './model';
import { type IWalletResync, Storage } from './storage';
import type { ExternalServicesConfig } from '../types/externalservices';
import type { GetAddressesOpts, UpgradeCheckOpts } from '../types/server';

type BwsLogger = typeof logger;

let request = _request;
const $ = singleton();

const Bitcore_ = {
  btc: Bitcore,
  bch: BitcoreCash,
  eth: Bitcore,
  matic: Bitcore,
  arb: Bitcore,
  base: Bitcore,
  op: Bitcore,
  arc: Bitcore,
  xrp: Bitcore,
  doge: BitcoreDoge,
  ltc: BitcoreLtc,
  sol: Bitcore,
};

const {
  Utils,
  Constants,
  Defaults,
  Services,
} = Common;

let initialized = false;
let doNotCheckV8 = false;
let isMoralisInitialized = false;

let lock: Lock;
let storage: Storage;
let blockchainExplorer: V8;
let blockchainExplorerOpts;
let messageBroker: MessageBroker;
let fiatRateService: FiatRateService;
let serviceVersion: string;

/**
 * Passes ClientErrors through. Logs anything else and replaces it with a generic error, so
 * storage and other internal details do not reach the client.
 */
function toClientError(action: string, err) {
  if (!err || err instanceof ClientError) return err;
  logger.error(`Error ${action}:`, err);
  return new Error('Internal server error');
}

interface IAddress {
  coin: string;
  chain: string;
  network: string;
  address: string;
  hasActivity?: boolean;
  isChange?: boolean;
}

export interface IWalletService {
  lock: Lock;
  storage: Storage;
  blockchainExplorer: V8;
  blockchainExplorerOpts: any;
  messageBroker: MessageBroker;
  fiatRateService: FiatRateService;
  notifyTicker: number;
  userAgent: string;
  walletId: string;
  copayerId: string;
  appName: string | null;
  appVersion: { agent?: string; major?: number | null; minor?: number | null } | null;
  parsedClientVersion?: { agent?: string; major?: number | null; minor?: number | null } | null;
  clientVersion: string;
  copayerIsSupportStaff: boolean;
  copayerIsMarketingStaff: boolean;
  request: any;
}
function boolToNum(x: boolean) {
  return x ? 1 : 0;
}
/**
 * Creates an instance of the Bitcore Wallet Service.
 * @constructor
 */
export class WalletService implements IWalletService {
  lock: Lock;
  storage: Storage;
  blockchainExplorer: V8;
  blockchainExplorerOpts: any;
  messageBroker: MessageBroker;
  fiatRateService: FiatRateService;
  notifyTicker: number;
  userAgent: string;
  walletId: string;
  copayerId: string;
  appName: string | null;
  appVersion: { agent?: string; major?: number | null; minor?: number | null; patch?: number | null } | null;
  parsedClientVersion?: { agent?: string; major?: number | null; minor?: number | null } | null;
  clientVersion: string;
  copayerIsSupportStaff: boolean;
  copayerIsMarketingStaff: boolean;
  request: any;
  externalServices: {
    banxa: BanxaService;
    changelly: ChangellyService;
    moonpay: MoonpayService;
    moonpaySwap: MoonpaySwapService;
    oneInch: OneInchService;
    ramp: RampService;
    sardine: SardineService;
    simplex: SimplexService;
    thorswap: ThorswapService;
    transak: TransakService;
    coinGecko: CoinGeckoService;
  };

  constructor() {
    if (!initialized) {
      throw new Error('Server not initialized');
    }

    this.lock = lock;
    this.storage = storage;
    this.blockchainExplorer = blockchainExplorer;
    this.blockchainExplorerOpts = blockchainExplorerOpts;
    this.messageBroker = messageBroker;
    this.fiatRateService = fiatRateService;
    this.notifyTicker = 0;
    // for testing
    //
    this.request = request;

    this.externalServices = {
      banxa: new BanxaService(),
      changelly: new ChangellyService(),
      moonpay: new MoonpayService(),
      moonpaySwap: new MoonpaySwapService(this.storage),
      oneInch: new OneInchService(this.storage),
      ramp: new RampService(),
      sardine: new SardineService(),
      simplex: new SimplexService(),
      thorswap: new ThorswapService(),
      transak: new TransakService(this.storage, this.lock),
      coinGecko: new CoinGeckoService(this.storage),
    };
  }
  /**
   * Gets the current version of BWS
   */
  static getServiceVersion() {
    if (!serviceVersion) {
      serviceVersion = 'bws-' + version;
    }

    return serviceVersion;
  }

  /**
   * Initializes global settings for all instances.
   * @param {Object} opts
   * @param {Storage} [opts.storage] - The storage provider.
   * @param {Storage} [opts.blockchainExplorer] - The blockchainExporer provider.
   * @param {Storage} [opts.doNotCheckV8] - only for testing
   * @param {Callback} cb
   */
  static initialize(opts, cb) {
    $.shouldBeFunction(cb, '');

    opts = opts || {};
    blockchainExplorer = opts.blockchainExplorer;
    blockchainExplorerOpts = opts.blockchainExplorerOpts;

    doNotCheckV8 = opts.doNotCheckV8;

    if (opts.request) {
      request = opts.request;
    }

    const initStorage = cb => {
      if (opts.storage) {
        storage = opts.storage;
        return cb();
      } else {
        const newStorage = new Storage();
        newStorage.connect(opts.storageOpts, err => {
          if (err) {
            return cb(err);
          }
          storage = newStorage;
          return cb();
        });
      }
    };

    const initMessageBroker = cb => {
      messageBroker = opts.messageBroker || new MessageBroker(opts.messageBrokerOpts);
      if (messageBroker) {
        messageBroker.onMessage(WalletService.handleIncomingNotifications);
      }

      return cb();
    };

    const initFiatRateService = cb => {
      if (opts.fiatRateService) {
        fiatRateService = opts.fiatRateService;
        return cb();
      } else {
        const newFiatRateService = new FiatRateService();
        const opts2 = opts.fiatRateServiceOpts || {};
        opts2.storage = storage;
        newFiatRateService.init(opts2, err => {
          if (err) {
            return cb(err);
          }

          fiatRateService = newFiatRateService;
          return cb();
        });
      }
    };

    // Init Moralis
    const initMoralis = async cb => {
      if (!config.moralis || !config.moralis.apiKey) {
        logger.warn('Moralis missing credentials');
        return cb();
      }

      if (!isMoralisInitialized) {
        try {
          logger.info('Initializing Moralis...');
          const API_KEY = config.moralis.apiKey;

          await Moralis.start({
            apiKey: API_KEY,
          });
          logger.info('Moralis initialized successfully!');
          isMoralisInitialized = true;
          return cb();
        } catch (err) {
          logger.error('Error initializing Moralis: ', err);
          isMoralisInitialized = false;
          return cb();
        }
      } else {
        return cb();
      }
    };

    async.series(
      [
        next => {
          initStorage(next);
        },
        next => {
          initMessageBroker(next);
        },
        next => {
          initFiatRateService(next);
        },
        next => {
          initMoralis(next);
        }
      ],
      err => {
        lock = opts.lock || new Lock(storage);

        if (err) {
          logger.error('Could not initialize: %o', err);
          throw err;
        }
        initialized = true;
        return cb();
      }
    );
  }

  static handleIncomingNotifications(_notification: INotification) {
    // do nothing here....
    // bc height cache is cleared on bcmonitor
  }

  static shutDown(cb) {
    if (!initialized) {
      return cb();
    }

    storage.disconnect(err => {
      if (err) {
        return cb(err);
      }

      initialized = false;
      return cb();
    });
  }

  /**
   * Gets an instance of the server without authentication.
   * @param {Object} opts
   * @param {string} opts.clientVersion - A string that identifies the client issuing the request
   */
  static getInstance(opts?): WalletService {
    opts = opts || {};

    const upgradeMessage = WalletService.upgradeNeeded(UPGRADES.bwc_$lt_1_2, opts);
    if (upgradeMessage) {
      throw Errors.UPGRADE_NEEDED.withMessageMaybe(upgradeMessage);
    }

    const server = new WalletService();
    server._setClientVersion(opts.clientVersion);
    server._setAppVersion(opts.userAgent);
    server.userAgent = opts.userAgent;
    return server;
  }

  /**
   * Gets an instance of the server after authenticating the copayer.
   * @param {Object} opts
   * @param {string} opts.copayerId - The copayer id making the request.
   * @param {string} opts.message - (Optional) The contents of the request to be signed.
   *  Only needed if no session token is provided.
   * @param {string} opts.signature - (Optional) Signature of message to be verified using
   * one of the copayer's requestPubKeys.
   * Only needed if no session token is provided.
   * @param {string} opts.session - (Optional) A valid session token previously obtained using
   * the #login method
   * @param {string} opts.clientVersion - A string that identifies the client issuing the request
   * @param {string} [opts.walletId] - The wallet id to use as current wallet
   * for this request (only when copayer is support staff).
   */
  static getInstanceWithAuth(opts, cb: (err: Error, server?: WalletService) => void): void {
    const withSignature = cb => {
      if (!checkRequired(opts, ['copayerId', 'message', 'signature'], cb)) {
        return;
      }

      let server: WalletService;
      try {
        server = WalletService.getInstance(opts);
      } catch (ex) {
        return cb(ex);
      }

      server.storage.fetchCopayerLookup(opts.copayerId).then(copayer => {
        if (!copayer) {
          return cb(Errors.NOT_AUTHORIZED.withMessage('Copayer not found'));
        }

        const isValid = !!server._getSigningKey(opts.message, opts.signature, copayer.requestPubKeys);
        if (!isValid) {
          return cb(Errors.NOT_AUTHORIZED.withMessage('Invalid signature'));
        }

        server.walletId = copayer.walletId;

        // allow overwrite walletid if the copayer is from the support team
        if (copayer.isSupportStaff) {
          server.walletId = opts.walletId || copayer.walletId;
          server.copayerIsSupportStaff = true;
        }
        if (copayer.isMarketingStaff) {
          server.copayerIsMarketingStaff = true;
        }

        server.copayerId = opts.copayerId;
        return cb(null, server);
      }).catch(err => cb(err));
    };

    const withSession = cb => {
      if (!checkRequired(opts, ['copayerId', 'session'], cb)) {
        return;
      }

      let server: WalletService;
      try {
        server = WalletService.getInstance(opts);
      } catch (ex) {
        return cb(ex);
      }

      server.storage.getSession(opts.copayerId, (err, s) => {
        if (err) {
          return cb(err);
        }

        const isValid = s && s.id === opts.session && s.isValid();
        if (!isValid) {
          return cb(Errors.NOT_AUTHORIZED.withMessage('Session expired'));
        }

        server.storage.fetchCopayerLookup(opts.copayerId).then(copayer => {
          if (!copayer) {
            return cb(Errors.NOT_AUTHORIZED.withMessage('Copayer not found'));
          }

          server.copayerId = opts.copayerId;
          server.walletId = copayer.walletId;
          return cb(null, server);
        }).catch(err => cb(err));
      });
    };

    const authFn = opts.session ? withSession : withSignature;
    return authFn(cb);
  }

  static getStorage() {
    if (!initialized) {
      throw new Error('Storage requested before server was initialized');
    }
    return storage;
  }

  static getMessageBroker() {
    if (!initialized) {
      throw new Error('Message broker requested before server was initialized');
    }
    return messageBroker;
  }

  _runLocked(cb, task, waitTime?: number) {
    $.checkState(this.walletId, 'Failed state: this.walletId undefined at <_runLocked()>');
    this.lock.runLocked(this.walletId, { waitTime }, cb, task);
  }

  _cleanLogArgs(args) {
    if (!args || args.length === 0) {
      return [];
    }
    if (!Array.isArray(args)) {
      args = [args];
    }
    for (let i = 0; i < args.length; i++) {
      args[i] = args[i]?.response ? JSON.parse(JSON.stringify(args[i])) : args[i];
    }
    return args;
  }

  logi(message: string, ...args: any[]): BwsLogger {
    args = this._cleanLogArgs(args);

    if (typeof message === 'string' && args.length > 0 && !message.endsWith('%o')) {
      for (let i = 0; i < args.length; i++) {
        message += ' %o';
      }
    }

    if (!this || !this.walletId) {
      return logger.warn(message, ...args);
    }

    message = '<' + this.walletId + '>' + message;
    return logger.info(message, ...args);
  }

  logw(message: string, ...args: any[]): BwsLogger {
    args = this._cleanLogArgs(args);

    if (typeof message === 'string' && args.length > 0 && !message.endsWith('%o')) {
      for (let i = 0; i < args.length; i++) {
        message += ' %o';
        args[i] = args[i]?.stack || args[i]?.message || args[i];
      }
    }

    if (!this || !this.walletId) {
      return logger.warn(message, ...args);
    }

    message = '<' + this.walletId + '>' + message;
    return logger.warn(message, ...args);
  }

  logd(message: string, ...args: any[]): BwsLogger {
    args = this._cleanLogArgs(args);

    if (typeof message === 'string' && args.length > 0 && !message.endsWith('%o')) {
      for (let i = 0; i < args.length; i++) {
        message += ' %o';
      }
    }

    if (!this || !this.walletId) {
      return logger.verbose(message, ...args);
    }

    message = '<' + this.walletId + '>' + message;
    return logger.verbose(message, ...args);
  }

  login(opts, cb) {
    let session;
    async.series(
      [
        next => {
          this.storage.getSession(this.copayerId, (err, s) => {
            if (err) {
              return next(err);
            }
            session = s;
            next();
          });
        },
        next => {
          if (!session || !session.isValid()) {
            session = Session.create({
              copayerId: this.copayerId,
              walletId: this.walletId
            });
          } else {
            session.touch();
          }
          next();
        },
        next => {
          this.storage.storeSession(session, next);
        }
      ],
      err => {
        if (err) {
          return cb(err);
        }
        if (!session) {
          return cb(new Error('Could not get current session for this copayer'));
        }

        return cb(null, session.id);
      }
    );
  }

  logout(_opts, _cb) {
    // this.storage.removeSession(this.copayerId, cb);
  }

  /**
   * Creates a new wallet.
   * @param {Object} opts
   * @param {string} opts.id The wallet id.
   * @param {string} opts.name The wallet name.
   * @param {number} opts.m Required copayers.
   * @param {number} opts.n Total copayers.
   * @param {string} opts.pubKey Public key to verify copayers joining have access to the wallet secret. It's basically a throw-away key.
   * @param {string} [opts.hardwareSourcePublicKey] Public key from a hardware device for this copayer.
   * @param {string} [opts.singleAddress] The wallet will only ever have one address. Only applies to UTXO chains. Default: false
   * @param {string} [opts.coin] The coin for this wallet (btc, bch, eth, doge, ltc). Default: btc
   * @param {string} [opts.chain] The chain for this wallet (btc, bch, eth, doge, ltc). Default: opts.coin
   * @param {string} [opts.network] The Bitcoin network for this wallet. Default: livenent
   * @param {string} [opts.account] BIP44 account number. Default: 0
   * @param {string} [opts.usePurpose48] For Multisig wallet, use purpose=48.
   * @param {boolean} [opts.useNativeSegwit] Sets addressType to P2WPKH, P2WSH, or P2TR (opts.segwitVersion = 1).
   * @param {number} [opts.segwitVersion] 0 (default) = P2WPKH, P2WSH; 1 = P2TR
   * @param {number} [opts.tssVersion] TSS version to use. Supplying this with n > 1 and a multisig chain (e.g. btc) will tell the wallet to use
   *                                   threshold insead of on-chain multisig. Otherwise, n > 1 and a non-multisig chain will default to TSS_KEYGEN_SCHEME_VERSION
   * @param {string} [opts.tssKeyId] TSS key session id. This is the id of the TSS key generation session that will be used to create the wallet.
   * @param {string} [opts.tssKeygenCopayerId] The ID of the copayer creating the wallet. Required for TSS version >= 1.3.
   */
  async createWallet(opts, cb) {
    let pubKey;

    // Validate before applying defaults or calling helpers that assume strings.
    // Ids are also used in storage queries, where an object would act as a query operator,
    // and the remaining fields are stored on the wallet as given.
    for (const field of [
      'chain', 'coin', 'network', 'id', 'tssKeyId', 'tssKeygenCopayerId',
      'name', 'hardwareSourcePublicKey', 'clientDerivedPublicKey'
    ]) {
      if (opts[field] != null && typeof opts[field] !== 'string') {
        return cb(new ClientError(`Invalid ${field}`));
      }
    }
    // A string or array would pass the TSS version range check by coercion.
    if (opts.tssVersion != null && typeof opts.tssVersion !== 'number') {
      return cb(new ClientError('Invalid tssVersion'));
    }

    opts.coin = opts.coin || Defaults.COIN;
    if (!opts.chain) {
      opts.chain = opts.coin; // chain === coin for stored clients
    }

    const upgradeMessage = this._upgradeNeeded([UPGRADES.BCH_bwc_$lt_8_3_multisig, UPGRADES.SOL_bwc_$lt_10_10_12], opts);
    if (upgradeMessage) {
      return cb(Errors.UPGRADE_NEEDED.withMessageMaybe(upgradeMessage));
    }

    if (!checkRequired(opts, ['name', 'm', 'n', 'pubKey'], cb)) {
      return;
    }

    if (!opts.name) {
      return cb(new ClientError('Invalid wallet name'));
    }

    if (!Wallet.verifyCopayerLimits(opts.m, opts.n)) {
      return cb(new ClientError('Invalid combination of required copayers / total copayers'));
    }

    if (!Utils.checkValueInCollection(opts.chain, Constants.CHAINS)) {
      return cb(new ClientError('Invalid chain'));
    }

    opts.network = Utils.getNetworkName(opts.chain, opts.network) || 'livenet';
    if (!Utils.checkValueInCollection(opts.network, Constants.NETWORKS[opts.chain])) {
      return cb(new ClientError('Invalid network'));
    }

    if (opts.network === 'regtest' && !config.allowRegtest) {
      return cb(new ClientError('Regtest is not allowed for this environment'));
    }

    try {
      // NOTE: this is just a shared pub key as part of the multisig
      // join secret. It's NOT the wallet's main xPubKey.
      pubKey = new Bitcore.PublicKey.fromString(opts.pubKey);
    } catch {
      return cb(new ClientError('Invalid public key'));
    }

    if (opts.n > 1) {
      const multisig = ChainService.supportsMultisig(opts.chain);
      const thresholdsig = ChainService.supportsThresholdsig(opts.chain);
      if (!multisig && !thresholdsig) {
        return cb(new ClientError('Multisig wallets are not supported for this chain'));
      }
      if (!multisig && !opts.tssKeyId) {
        return cb(new ClientError('TSS key session id is required for this chain'));
      }
    }

    if (opts.tssKeyId) {
      const keySession = await storage.fetchTssKeyGenSession({ id: opts.tssKeyId });
      if (!keySession || !keySession.sharedPublicKey) {
        // TODO: support importing a TSS key that was generated outside of this BWS instance.
        return cb(new ClientError('Invalid TSS key session id'));
      }

      opts.tssVersion = opts.tssVersion || keySession.schemeVersion || Defaults.TSS_KEYGEN_SCHEME_VERSION;
      if (!(opts.tssVersion >= Constants.TSS_KEYGEN_SCHEME_VERSION_MIN && opts.tssVersion <= Constants.TSS_KEYGEN_SCHEME_VERSION_MAX)) {
        return cb(new ClientError('Invalid TSS version'));
      }

      if (opts.tssVersion >= 1.3) {
        if (!opts.tssKeygenCopayerId) {
          return cb(new ClientError('Copayer ID is required for TSS version >= 1.3'));
        }
        // This is only a sanity check to prevent problems down the line. If this is somehow
        // spoofed, there are more strict authorization checks later in the wallet creation flow.
        if (keySession.participants.indexOf(opts.tssKeygenCopayerId) !== 0) {
          return cb(new ClientError('Only the TSS session leader can create a wallet'));
        }
      }

      // TSS wallets behave like a single-sig
      opts.m = 1;
      opts.n = 1;
    }

    const derivationStrategy = Constants.DERIVATION_STRATEGIES.BIP44;
    let addressType: string = opts.n === 1 ? Constants.SCRIPT_TYPES.P2PKH : Constants.SCRIPT_TYPES.P2SH;

    if (opts.useNativeSegwit && Utils.checkValueInCollection(opts.chain, Constants.NATIVE_SEGWIT_CHAINS)) {
      switch (Number(opts.segwitVersion)) {
        case 0:
        default:
          addressType = opts.n === 1 ? Constants.SCRIPT_TYPES.P2WPKH : Constants.SCRIPT_TYPES.P2WSH;
          break;
        case 1:
          if (!Utils.checkValueInCollection(opts.chain, Constants.TAPROOT_CHAINS)) {
            return cb(new ClientError('Invalid chain for P2TR'));
          }
          addressType = Constants.SCRIPT_TYPES.P2TR;
          break;
      }
    }

    if (ChainService.isSingleAddress(opts.chain)) {
      opts.singleAddress = true;
    }

    let newWallet;
    async.series(
      [
        acb => {
          if (!opts.id) {
            return acb();
          }

          this.storage.fetchWallet(opts.id, (err, wallet) => {
            if (wallet) {
              return acb(Errors.WALLET_ALREADY_EXISTS);
            }
            return acb(err);
          });
        },
        acb => {
          const wallet = Wallet.create({
            id: opts.id,
            name: opts.name,
            m: opts.m,
            n: opts.n,
            coin: opts.coin,
            chain: opts.chain, // chain === coin for stored wallets
            network: opts.network,
            pubKey: pubKey.toString(),
            singleAddress: !!opts.singleAddress,
            derivationStrategy,
            addressType,
            nativeCashAddr: opts.nativeCashAddr,
            usePurpose48: opts.n > 1 && !opts.tssVersion && !!opts.usePurpose48,
            hardwareSourcePublicKey: opts.hardwareSourcePublicKey,            
            clientDerivedPublicKey: opts.clientDerivedPublicKey,
            tssVersion: opts.tssVersion,
            tssKeyId: opts.tssKeyId
          });
          this.storage.storeWallet(wallet, err => {
            this.logd('Wallet created', wallet.id, opts.network);
            newWallet = wallet;
            return acb(err);
          });
        }
      ],
      err => {
        return cb(err, newWallet ? newWallet.id : null);
      }
    );
  }

  /**
   * Retrieves a wallet from storage.
   * @param {Object} opts
   * @returns {Object} wallet
   */
  getWallet(opts, cb: (err: Error | null, wallet?: Wallet) => void) {
    this.storage.fetchWallet(this.walletId, (err, wallet) => {
      if (err) return cb(err);
      if (!wallet) return cb(Errors.WALLET_NOT_FOUND);
      if (this._upgradeNeeded(UPGRADES.SOL_bwc_$lt_10_10_12, wallet)) return cb(Errors.UPGRADE_NEEDED);

      // cashAddress migration
      if (wallet.coin != 'bch' || wallet.nativeCashAddr) return cb(null, wallet);

      // only for testing
      if (opts.doNotMigrate) return cb(null, wallet);

      // backwards compatibility
      if (!wallet.chain) wallet.chain = Utils.getChain(wallet.coin);

      // remove someday...
      logger.info(`Migrating wallet ${wallet.id} to cashAddr`);
      this.storage.migrateToCashAddr(this.walletId, e => {
        if (e) return cb(e);
        wallet.nativeCashAddr = true;
        return this.storage.storeWallet(wallet, e => {
          if (e) return cb(e);
          return cb(e, wallet);
        });
      });
    });
  }

  /**
   * Retrieves a wallet from storage.
   * @param {Object} opts
   * @param {string} opts.identifier - The identifier associated with the wallet (one of: walletId, address, txid).
   * @param {string} opts.walletCheck - Check v8 wallet sync
   * @returns {Object} wallet
   */
  getWalletFromIdentifier(opts, cb) {
    if (!opts.identifier) return cb();

    const end = (err, ret) => {
      if (opts.walletCheck && !err && ret) {
        // asked for explicitly, so check now
        return this.syncWallet(ret, cb, false, 0, false, true);
      } else {
        return cb(err, ret);
      }
    };

    let walletId;
    async.parallel(
      [
        done => {
          this.storage.fetchWallet(opts.identifier, (err, wallet) => {
            if (wallet) walletId = wallet.id;
            return done(err);
          });
        },
        done => {
          this.storage.fetchAddressByChain(Defaults.CHAIN, opts.identifier, (err, address) => {
            if (address) walletId = address.walletId;
            return done(err);
          });
        },
        done => {
          // sent txs
          this.storage.fetchTxByHash(opts.identifier, (err, tx) => {
            if (tx) walletId = tx.walletId;
            return done(err);
          });
        }
      ],
      err => {
        if (err) return cb(err);
        if (walletId) {
          return this.storage.fetchWallet(walletId, end);
        }

        return cb();
      }
    );
  }

  /**
   * Retrieves wallet status.
   * @param {Object} opts
   * @param {Object} opts.includeExtendedInfo - Include PKR info & address managers for wallet & copayers
   * @param {Object} opts.includeServerMessages - Include server messages array
   * @param {Object} opts.tokenAddress - (Optional) Token contract address to pass in getBalance
   * @param {Object} opts.multisigContractAddress - (Optional) Multisig ETH contract address to pass in getBalance
   * @param {Object} opts.network - (Optional ETH MULTISIG) Multisig ETH contract address network
   * @param {string} opts.numberFormat Returns txp tx-build values as 'string', 'hex', or 'number' (default)
   * @returns {Object} status
   */
  getStatus(opts, cb) {
    opts = opts || {};

    const status: {
      wallet?: Partial<IWallet>;
      serverMessage?: {
        title: string;
        body: string;
        link: string;
        id: string;
        dismissible: boolean;
        category: string;
        app: string;
      };
      serverMessages?: Array<{
        title: string;
        body: string;
        link: string;
        id: string;
        dismissible: boolean;
        category: string;
        app: string;
        priority: number;
      }>;
      balance?: string;
      pendingTxps?: ITxProposal[];
      preferences?: boolean;
    } = {};
    this.getWallet({}, (err, fetchedWallet: Wallet) => {
      if (err) return cb(err);

      // Read the wallet once, and give each step its own copy, the same as reading it again: the steps change their
      // wallet in place (this one strips copayer data, the balance code sets tokenAddress on it), and the balance step
      // can store its copy whole.
      const copyOfWallet = () => Wallet.fromObj(fetchedWallet.toObject());
      const omit = (obj, keys: string[]): any => Object.fromEntries(Object.entries(obj).filter(([key]) => !keys.includes(key)));
      async.parallel(
        [
          next => {
            let wallet: Partial<Wallet> = copyOfWallet();
            const walletExtendedKeys = ['publicKeyRing', 'pubKey', 'addressManager'];
            const copayerExtendedKeys = ['xPubKey', 'requestPubKey', 'signature', 'addressManager', 'customData'];

            wallet.copayers = (wallet.copayers || []).map(copayer => {
              if (copayer.id == this.copayerId) return copayer;
              return omit(copayer, ['customData']);
            });
            if (!opts.includeExtendedInfo) {
              wallet = omit(wallet, walletExtendedKeys);
              wallet.copayers = (wallet.copayers || []).map(copayer => {
                return omit(copayer, copayerExtendedKeys);
              }) as Copayer[];
            }
            status.wallet = wallet;

            if (opts.includeServerMessages) {
              status.serverMessages = serverMessages(wallet, this.appName, this.appVersion);
            } else {
              status.serverMessage = deprecatedServerMessage(wallet, this.appName, this.appVersion);
            }
            next();
          },
          next => {
            this.getBalance({ ...opts, wallet: copyOfWallet() }, (err, balance) => {
              // ignore WALLET_NEED_SCAN err is includeExtendedInfo is given
              // (to allow `importWallet` to import a wallet, while scan has
              // failed)
              if (opts.includeExtendedInfo) {
                if (err && err.code != 'WALLET_NEED_SCAN') {
                  return next(err);
                }
              } else if (err) {
                return next(err);
              }

              status.balance = balance;
              next();
            });
          },
          next => {
            this.getPendingTxs({ ...opts, wallet: copyOfWallet() }, (err, pendingTxps) => {
              if (err) return next(err);
              status.pendingTxps = pendingTxps;
              next();
            });
          },
          next => {
            this.getPreferences({}, (err, preferences) => {
              if (err) return next(err);
              status.preferences = preferences;
              next();
            });
          }
        ],
        err => {
          if (err) return cb(err);
          return cb(null, status);
        }
      );
    });
  }

  /**
   * Verifies a signature
   * @param text
   * @param signature
   * @param pubKeys
   */
  _verifySignature(text, signature, pubkey) {
    return Utils.verifyMessage(text, signature, pubkey);
  }

  /**
   * Verifies a request public key
   * @param requestPubKey
   * @param signature
   * @param xPubKey
   */
  _verifyRequestPubKey(requestPubKey, signature, xPubKey) {
    const pub = new Bitcore.HDPublicKey(xPubKey).deriveChild(Constants.PATHS.REQUEST_KEY_AUTH).publicKey;
    return Utils.verifyMessage(requestPubKey, signature, pub.toString());
  }

  /**
   * Verifies signature againt a collection of pubkeys
   * @param text
   * @param signature
   * @param pubKeys
   */
  _getSigningKey(text, signature, pubKeys) {
    return pubKeys.find(item => {
      return this._verifySignature(text, signature, item.key);
    });
  }

  /**
   * _notify
   *
   * @param {String} type
   * @param {Object} data
   * @param {Object} opts
   * @param {Boolean} opts.isGlobal - If true, the notification is not issued on behalf of any particular copayer (defaults to false)
   */
  _notify(type, data, opts, cb?: (err?: any, data?: any) => void) {
    if (typeof opts === 'function') {
      cb = opts;
      opts = {};
    }
    opts = opts || {};

    // this.logi('Notification', type);

    cb = cb || function() { };

    const walletId = this.walletId || data.walletId;
    const copayerId = this.copayerId || data.copayerId;

    $.checkState(walletId, 'Failed state: walletId undefined at <_notify()>');

    const notification = Notification.create({
      type,
      data,
      ticker: this.notifyTicker++,
      creatorId: opts.isGlobal ? null : copayerId,
      walletId
    });

    this.storage.storeNotification(walletId, notification, () => {
      this.messageBroker.send(notification);
      return cb();
    });
  }

  _notifyTxProposalAction(type, txp, extraArgs, cb?: (err?: any, data?: any) => void) {
    if (typeof extraArgs === 'function') {
      cb = extraArgs;
      extraArgs = {};
    }

    const data = Object.assign(
      {
        txProposalId: txp.id,
        creatorId: txp.creatorId,
        amount: txp.getTotalAmount(),
        message: txp.message,
        tokenAddress: txp.tokenAddress,
        multisigContractAddress: txp.multisigContractAddress
      },
      extraArgs
    );
    this._notify(type, data, {}, cb);
  }

  _addCopayerToWallet(
    wallet: Wallet,
    opts: JoinWalletOpts,
    cb: (err: ClientError | null, result?: { copayerId: string | null; wallet: Wallet }) => void
  ) {
    const copayer = Copayer.create({
      coin: wallet.coin,
      chain: wallet.chain, // chain === coin for stored clients
      name: opts.name,
      copayerIndex: wallet.copayers.length,
      xPubKey: opts.xPubKey,
      hardwareSourcePublicKey: opts.hardwareSourcePublicKey,
      clientDerivedPublicKey: opts.clientDerivedPublicKey,
      requestPubKey: opts.requestPubKey,
      signature: opts.copayerSignature,
      customData: opts.customData,
      derivationStrategy: wallet.derivationStrategy
    });

    this.storage.fetchCopayerLookup(copayer.id).then(res => {
      if (res) return cb(Errors.COPAYER_REGISTERED);

      if (opts.dryRun)
        return cb(null, {
          copayerId: null,
          wallet
        });

      wallet.addCopayer(copayer);
      this.storage.storeWalletAndUpdateCopayersLookup(wallet, err => {
        if (err) return cb(err);

        async.series(
          [
            next => {
              this._notify(
                'NewCopayer',
                {
                  walletId: opts.walletId,
                  copayerId: copayer.id,
                  copayerName: copayer.name
                },
                {},
                next
              );
            },
            next => {
              if (wallet.isComplete() && wallet.isShared()) {
                this._notify(
                  'WalletComplete',
                  {
                    walletId: opts.walletId
                  },
                  {
                    isGlobal: true
                  },
                  next
                );
              } else {
                next();
              }
            }
          ],
          () => {
            return cb(null, {
              copayerId: copayer.id,
              wallet
            });
          }
        );
      });
    }).catch(err => cb(err));
  }

  _addKeyToCopayer(wallet: Wallet, copayer: Copayer, opts, cb) {
    try {
      wallet.addCopayerRequestKey(copayer.id, opts.requestPubKey, opts.signature, opts.restrictions, opts.name);
    } catch (err) {
      return cb(err);
    }

    this.storage.storeWalletAndUpdateCopayersLookup(wallet, err => {
      if (err) return cb(err);

      return cb(null, {
        copayerId: copayer.id,
        wallet
      });
    });
  }

  /**
   * Adds access to a given copayer
   *
   * @param {Object} opts
   * @param {string} opts.copayerId - The copayer id
   * @param {string} opts.requestPubKey - Public Key used to check requests from this copayer.
   * @param {string} opts.copayerSignature - S(requestPubKey). Used by other copayers to verify the that the copayer is himself (signed with REQUEST_KEY_AUTH)
   * @param {string} opts.restrictions
   *    - cannotProposeTXs
   *    - cannotXXX TODO
   * @param {string} opts.name  (name for the new access)
   */
  addAccess(opts, cb) {
    const reply = cb;
    cb = (err, result?) => reply(toClientError('adding access', err), result);

    if (!checkRequired(opts, ['copayerId', 'requestPubKey', 'signature'], cb)) return;
    // These are stored on the copayer's new request key as given.
    for (const field of ['requestPubKey', 'signature']) {
      if (typeof opts[field] !== 'string') return cb(new ClientError(`Invalid ${field}`));
    }
    if (opts.name != null && typeof opts.name !== 'string') return cb(new ClientError('Invalid name'));
    if (opts.restrictions != null && !WalletService._isValidRestrictions(opts.restrictions)) {
      return cb(new ClientError('Invalid restrictions'));
    }

    this.storage.fetchCopayerLookup(opts.copayerId).then(copayer => {
      if (!copayer) return cb(Errors.NOT_AUTHORIZED);
      this.storage.fetchWallet(copayer.walletId, (err, wallet) => {
        if (err) return cb(err);
        if (!wallet) return cb(Errors.NOT_AUTHORIZED);

        const target = wallet.copayers.find(c => c.id === opts.copayerId);
        if (!target?.xPubKey) return cb(Errors.NOT_AUTHORIZED);

        try {
          const isValid = this._verifyRequestPubKey(opts.requestPubKey, opts.signature, target.xPubKey);
          if (!isValid) return cb(Errors.NOT_AUTHORIZED);
        } catch {
          return cb(Errors.NOT_AUTHORIZED);
        }

        if (copayer.requestPubKeys.length > Defaults.MAX_KEYS) return cb(Errors.TOO_MANY_KEYS);
        if (!wallet.isComplete()) return cb(Errors.WALLET_NOT_COMPLETE);

        this._addKeyToCopayer(wallet, copayer, opts, cb);
      });
    }).catch(err => cb(err));
  }

  _setClientVersion(version) {
    delete this.parsedClientVersion;
    this.clientVersion = version;
  }

  _setAppVersion(userAgent) {
    const parsed = Utils.parseAppVersion(userAgent);
    if (!parsed) {
      this.appName = this.appVersion = null;
    } else {
      this.appName = parsed.app!;
      this.appVersion = parsed;
    }
  }

  _parseClientVersion() {
    if (this.parsedClientVersion == null) {
      this.parsedClientVersion = Utils.parseVersion(this.clientVersion);
    }
    return this.parsedClientVersion;
  }

  _clientSupportsPayProRefund() {
    const version = this._parseClientVersion();
    if (!version) return false;
    if (version.agent != 'bwc') return true;
    if (Number(version.major) < 1 || (version.major == 1 && Number(version.minor) < 2)) return false;
    return true;
  }

  /**
   * Restrictions on a request key are stored but not read. They are documented as a string,
   * and default to an empty object, so accept a string or a flat object with plain keys and
   * primitive values. Keys must start with a letter and must not be toBSON: the BSON serializer
   * throws on _bsontype and toBSON keys, and by then storeWalletAndUpdateCopayersLookup has
   * already deleted the wallet's copayer lookups.
   */
  static _isValidRestrictions(restrictions) {
    if (typeof restrictions === 'string') return true;
    if (!restrictions || typeof restrictions !== 'object' || Array.isArray(restrictions)) return false;
    return Object.entries(restrictions).every(([key, value]) =>
      /^[A-Za-z]\w*$/.test(key) && key !== 'toBSON' && ['boolean', 'number', 'string'].includes(typeof value)
    );
  }

  static _getCopayerHash(name, xPubKey, requestPubKey) {
    return [name, xPubKey, requestPubKey].join('|');
  }

  /**
   * Joins a wallet in creation.
   */
  joinWallet(
    opts: JoinWalletOpts,
    cb: (err: ClientError | null, result?: { copayerId: string | null; wallet: Wallet }) => void
  ) {
    const reply = cb;
    cb = (err, result?) => reply(toClientError('joining wallet', err), result);

    // xPubKey is the canonical copayer identity in the current protocol. Alternate public-key
    // fields are ancillary metadata; supporting an xPubKey-less copayer requires a versioned
    // end-to-end identity protocol rather than a local identity fallback.
    // SECURITY: xPubKey is required for every join, including hardwareSourcePublicKey/
    // clientDerivedPublicKey ones. Copayer.xPubToCopayerId() (called below both for the TSS
    // participant check and inside Copayer.create()) now throws on a missing xpub for every
    // coin (see its own guard), so an xPubKey-less join can no longer derive a copayer id at
    // all. bitcore-wallet-client's only join path (_doJoinWallet) always sends a real
    // xPubKey regardless of these two fields, so this doesn't restrict any flow this repo's
    // own client exercises - see the TSS-participant comment below for how that was confirmed.
    if (!checkRequired(opts, ['walletId', 'name', 'requestPubKey', 'copayerSignature', 'xPubKey'], cb)) return;
    if (!opts.name || typeof opts.name !== 'string') return cb(new ClientError('Invalid copayer name'));
    // These are stored on the copayer as given. The signed copayer hash joins name, xPubKey and
    // requestPubKey into one string, so the signature does not prove they are strings.
    for (const field of ['xPubKey', 'requestPubKey', 'copayerSignature']) {
      if (typeof opts[field] !== 'string') {
        return cb(new ClientError(`Invalid ${field}`));
      }
    }
    for (const field of ['hardwareSourcePublicKey', 'clientDerivedPublicKey', 'customData']) {
      if (opts[field] != null && typeof opts[field] !== 'string') {
        return cb(new ClientError(`Invalid ${field}`));
      }
    }

    opts.coin = opts.coin || Defaults.COIN;
    if (!opts.chain) {
      opts.chain = opts.coin; // chain === coin for stored clients
    }
    if (!Utils.checkValueInCollection(opts.chain, Constants.CHAINS)) return cb(new ClientError('Invalid coin'));
    if (opts.tssKeygenChain != null && !Utils.checkValueInCollection(opts.tssKeygenChain, Constants.CHAINS)) {
      return cb(new ClientError('Invalid TSS keygen chain'));
    }

    // xPubKey is parsed and validated for every join; ancillary fields never suppress it.
    // A future update will re-add conditional logic which allows opts.hardwareSourcePublicKey
    // or opts.clientDerivedPublicKey to circumvent this requirement
    let xPubKey;
    try {
      xPubKey = Bitcore_[opts.chain].HDPublicKey(opts.xPubKey);
    } catch {
      return cb(new ClientError('Invalid extended public key'));
    }
    if (xPubKey.network == null) {
      return cb(new ClientError('Invalid extended public key'));
    }

    this.walletId = opts.walletId;
    this._runLocked(cb, lockedCb => {
      // Called at most once, so a throw after a reply cannot answer the request twice.
      const cb = _.once(lockedCb);
      const onWallet = async (err, wallet) => {
        if (err) return cb(err);
        if (!wallet) return cb(Errors.WALLET_NOT_FOUND);

        // SECURITY: opts.hardwareSourcePublicKey or opts.clientDerivedPublicKey may not
        // circumvent the required checks below. A future update may enable either to replace xPubKey
        // That is currently not supported

        if (this._upgradeNeeded(UPGRADES.BCH_bwc_$lt_8_3_multisig, { chain: opts.chain, n: wallet.n })) {
          return cb(Errors.UPGRADE_NEEDED.withMessage('BWC clients < 8.3 are no longer supported for multisig BCH wallets.'));
        }
        if (this._upgradeNeeded([UPGRADES.bwc_$lt_8_4_multisig_purpose48, UPGRADES.bwc_$lt_8_17_multisig_p2wsh], wallet)) {
          return cb(Errors.UPGRADE_NEEDED.withMessage('Please upgrade your client to join this multisig wallet'));
        }
        if (this._upgradeNeeded(UPGRADES.SOL_bwc_$lt_10_10_12, wallet)) {
          return cb(Errors.UPGRADE_NEEDED);
        }


        if (opts.chain != wallet.chain) {
          return cb(new ClientError('The wallet you are trying to join was created for a different chain'));
        }

        if (!Utils.compareNetworks(wallet.network, xPubKey.network.name, wallet.chain)) {
          return cb(new ClientError('The wallet you are trying to join was created for a different network'));
        }

        // New client trying to join legacy wallet
        if (wallet.derivationStrategy == Constants.DERIVATION_STRATEGIES.BIP45) {
          return cb(
            new ClientError('The wallet you are trying to join was created with an older version of the client app.')
          );
        }

        const hash = WalletService._getCopayerHash(opts.name, opts.xPubKey, opts.requestPubKey);
        if (!this._verifySignature(hash, opts.copayerSignature, wallet.pubKey)) {
          return cb(new ClientError());
        }

        if (wallet.copayers?.find(c => c.xPubKey === opts.xPubKey))
          return cb(Errors.COPAYER_IN_WALLET);

        if (wallet.tssKeyId) {
          const keySession = await storage.fetchTssKeyGenSession({ id: wallet.tssKeyId });
          // A sibling wallet on another network (e.g. livenet -> testnet) has an xPubKey serialized for that network,
          // but the keygen session's copayer IDs were derived from the xPubKey serialized for the session's network.
          const idChain = opts.tssKeygenChain || opts.chain!;
          const copayerIds = new Set([
            Copayer.xPubToCopayerId(idChain, opts.xPubKey), // this is probably a duplicate of one of the next two entries, but just in case.
            Copayer.xPubToCopayerId(idChain, Utils.convertXPubKeyForNetwork(opts.xPubKey, idChain, 'livenet')),
            Copayer.xPubToCopayerId(idChain, Utils.convertXPubKeyForNetwork(opts.xPubKey, idChain, 'testnet'))
          ]);

          if (!keySession?.participants.some(id => copayerIds.has(id))) {
            return cb(Errors.TSS_NON_PARTICIPANT);
          }
          return this._addCopayerToWallet(wallet, opts, cb);
        }

        if (wallet.copayers.length == wallet.n) return cb(Errors.WALLET_FULL);

        this._addCopayerToWallet(wallet, opts, cb);
      };

      this.storage.fetchWallet(opts.walletId, (err, wallet) => {
        // This runs inside a storage callback: an error thrown by onWallet would be unhandled
        // and exit the process, and the wallet lock would stay held. Answer it here instead.
        onWallet(err, wallet).catch(err => cb(err));
      });
    });
  }

  /**
   * Save copayer preferences for the current wallet/copayer pair.
   * @param {Object} opts
   * @param {string} opts.email - Email address for notifications.
   * @param {string} opts.language - Language used for notifications.
   * @param {string} opts.unit - Bitcoin unit used to format amounts in notifications.
   * @param {string} opts.tokenAddresses - Linked token addresses
   * @param {string} opts.multisigEthInfo - Linked multisig eth wallet info
   * @param {string} opts.maticTokenAddresses - Linked token addresses
   * @param {string} opts.opTokenAddresses - Linked token addresses
   * @param {string} opts.baseTokenAddresses - Linked token addresses
   * @param {string} opts.arbTokenAddresses - Linked token addresses
   * @param {string[]} opts.arcTokenAddresses - Linked Arc ERC20 token addresses
   * @param {string} opts.solTokenAddresses - Linked token addresses
   * @param {string} opts.multisigMaticInfo - Linked multisig eth wallet info
   *
   */
  savePreferences(opts, cb) {
    opts = opts || {};

    const preferences = [
      {
        name: 'email',
        isValid(value) {
          return EmailValidator.validate(value);
        }
      },
      {
        name: 'language',
        isValid(value) {
          return typeof value === 'string' && value.length == 2;
        }
      },
      {
        name: 'unit',
        isValid(value) {
          return typeof value === 'string' && ['btc', 'bit'].includes(value.toLowerCase());
        }
      },
      {
        name: 'tokenAddresses',
        isValid(value) {
          return Array.isArray(value) && value.every(x => Validation.validateAddress('eth', 'mainnet', x));
        }
      },
      {
        name: 'multisigEthInfo',
        isValid(value) {
          return (
            Array.isArray(value) &&
            value.every(x => Validation.validateAddress('eth', 'mainnet', x.multisigContractAddress))
          );
        }
      },
      {
        name: 'maticTokenAddresses',
        isValid(value) {
          return Array.isArray(value) && value.every(x => Validation.validateAddress('matic', 'mainnet', x));
        }
      },
      {
        name: 'multisigMaticInfo',
        isValid(value) {
          return (
            Array.isArray(value) &&
            value.every(x => Validation.validateAddress('matic', 'mainnet', x.multisigContractAddress))
          );
        }
      },
      {
        name: 'opTokenAddresses',
        isValid(value) {
          return Array.isArray(value) && value.every(x => Validation.validateAddress('op', 'mainnet', x));
        }
      },
      {
        name: 'baseTokenAddresses',
        isValid(value) {
          return Array.isArray(value) && value.every(x => Validation.validateAddress('base', 'mainnet', x));
        }
      },
      {
        name: 'arbTokenAddresses',
        isValid(value) {
          return Array.isArray(value) && value.every(x => Validation.validateAddress('arb', 'mainnet', x));
        }
      },
      {
        name: 'arcTokenAddresses',
        isValid(value) {
          return Array.isArray(value) && value.every(address =>
            Validation.validateAddress('arc', 'mainnet', address) &&
            address.toLowerCase() !== Constants.ARC.USDC_CONTRACT_ADDRESS);
        }
      },
      {
        name: 'solTokenAddresses',
        isValid(value) {
          return Array.isArray(value) && value.every(x => Validation.validateAddress('sol', 'mainnet', x));
        }
      },
    ];

    opts = _.pick(opts, preferences.map(p => p.name));
    try {
      for (const preference of preferences) {
        const value = opts[preference.name];
        if (!value) continue;
        if (!preference.isValid(value)) {
          throw new Error('Invalid ' + preference.name);
        }
      }
    } catch (ex) {
      return cb(new ClientError(ex));
    }

    this.getWallet({}, (err, wallet: Wallet) => {
      if (err) return cb(err);

      if (!Constants.EVM_CHAINS[wallet.chain.toUpperCase()]) {
        opts.tokenAddresses = null;
        opts.multisigEthInfo = null;
      }

      if (wallet.coin != 'matic') {
        opts.maticTokenAddresses = null;
        opts.multisigMaticInfo = null;
      }

      this._runLocked(cb, cb => {
        this.storage.fetchPreferences<Preferences>(this.walletId, this.copayerId, (err, oldPref) => {
          if (err) return cb(err);

          const newPref = Preferences.create({
            walletId: this.walletId,
            copayerId: this.copayerId
          });
          const preferences = Preferences.fromObj(_.defaults(newPref, opts, oldPref));

          // merge eth tokenAddresses
          if (opts.tokenAddresses) {
            oldPref = oldPref || {} as Preferences;
            oldPref.tokenAddresses = oldPref.tokenAddresses || [];
            preferences.tokenAddresses = _.uniq(oldPref.tokenAddresses.concat(opts.tokenAddresses));
          }

          // merge eth multisigEthInfo
          if (opts.multisigEthInfo) {
            oldPref = oldPref || {} as Preferences;
            oldPref.multisigEthInfo = oldPref.multisigEthInfo || [];

            preferences.multisigEthInfo = _.uniq(
              oldPref.multisigEthInfo.concat(opts.multisigEthInfo).reduce((x: any[], y: any) => {
                let exists = false;
                for (let e of x) {
                  // add new token addresses linked to the multisig wallet
                  if (e.multisigContractAddress === y.multisigContractAddress) {
                    e.tokenAddresses = e.tokenAddresses || [];
                    y.tokenAddresses = _.uniq(e.tokenAddresses.concat(y.tokenAddresses));
                    e = Object.assign(e, y);
                    exists = true;
                  }
                }
                return exists ? x : [...x, y];
              }, []) as object[]
            );
          }

          // merge matic tokenAddresses
          if (opts.maticTokenAddresses) {
            oldPref = oldPref || {} as Preferences;
            oldPref.maticTokenAddresses = oldPref.maticTokenAddresses || [];
            preferences.maticTokenAddresses = _.uniq(oldPref.maticTokenAddresses.concat(opts.maticTokenAddresses));
          }

          // merge op tokenAddresses
          if (opts.opTokenAddresses) {
            oldPref = oldPref || {} as Preferences;
            oldPref.opTokenAddresses = oldPref.opTokenAddresses || [];
            preferences.opTokenAddresses = _.uniq(oldPref.opTokenAddresses.concat(opts.opTokenAddresses));
          }

          // merge base tokenAddresses
          if (opts.baseTokenAddresses) {
            oldPref = oldPref || {} as Preferences;
            oldPref.baseTokenAddresses = oldPref.baseTokenAddresses || [];
            preferences.baseTokenAddresses = _.uniq(oldPref.baseTokenAddresses.concat(opts.baseTokenAddresses));
          }

          // merge arb tokenAddresses
          if (opts.arbTokenAddresses) {
            oldPref = oldPref || {} as Preferences;
            oldPref.arbTokenAddresses = oldPref.arbTokenAddresses || [];
            preferences.arbTokenAddresses = _.uniq(oldPref.arbTokenAddresses.concat(opts.arbTokenAddresses));
          }

          if (opts.arcTokenAddresses) {
            oldPref = oldPref || {} as Preferences;
            oldPref.arcTokenAddresses = oldPref.arcTokenAddresses || [];
            preferences.arcTokenAddresses = _.uniq(oldPref.arcTokenAddresses.concat(opts.arcTokenAddresses)
              .map(address => address.toLowerCase()));
          }

          if (opts.solTokenAddresses) {
            oldPref = oldPref || {} as Preferences;
            oldPref.solTokenAddresses = oldPref.solTokenAddresses || [];
            preferences.solTokenAddresses = _.uniq(oldPref.solTokenAddresses.concat(opts.solTokenAddresses));
          }

          // merge matic multisigMaticInfo
          if (opts.multisigMaticInfo) {
            oldPref = oldPref || {} as Preferences;
            oldPref.multisigMaticInfo = oldPref.multisigMaticInfo || [];

            preferences.multisigMaticInfo = _.uniq(
              oldPref.multisigMaticInfo.concat(opts.multisigMaticInfo).reduce((x: any[], y: any) => {
                let exists = false;
                for (let e of x) {
                  // add new token addresses linked to the multisig wallet
                  if (e.multisigContractAddress === y.multisigContractAddress) {
                    e.maticTokenAddresses = e.maticTokenAddresses || [];
                    y.maticTokenAddresses = _.uniq(e.maticTokenAddresses.concat(y.maticTokenAddresses));
                    e = Object.assign(e, y);
                    exists = true;
                  }
                }
                return exists ? x : [...x, y];
              }, []) as object[]
            );
          }
          this.storage.storePreferences(preferences, err => {
            return cb(err);
          });
        });
      });
    });
  }

  /**
   * Retrieves a preferences for the current wallet/copayer pair.
   * @param {Object} opts
   * @returns {Object} preferences
   */
  getPreferences(opts, cb) {
    this.storage.fetchPreferences(this.walletId, this.copayerId, (err, preferences) => {
      if (err) return cb(err);
      return cb(null, preferences || {});
    });
  }

  _canCreateAddress(ignoreMaxGap, cb) {
    if (ignoreMaxGap) return cb(null, true);

    const newest = { noChange: true, reverse: true, limit: Defaults.MAX_MAIN_ADDRESS_GAP };
    this.storage.fetchAddressesPage(this.walletId, newest, (err, addresses?: IAddress[]) => {
      if (err) return cb(err);
      const latestAddresses = addresses!.reverse();
      if (
        latestAddresses.length < Defaults.MAX_MAIN_ADDRESS_GAP ||
        latestAddresses.some(a => a.hasActivity)
      )
        return cb(null, true);

      const bc = this._getBlockchainExplorer(latestAddresses[0].coin, latestAddresses[0].network);
      if (!bc) return cb(new Error('Could not get blockchain explorer instance'));
      let activityFound = false;
      let i = latestAddresses.length;
      async.whilst(
        () => {
          return i > 0 && !activityFound;
        },
        next => {
          bc.getAddressActivity(latestAddresses[--i].address, (err, res) => {
            if (err) return next(err);
            activityFound = !!res;
            return next();
          });
        },
        err => {
          if (err) return cb(err);
          if (!activityFound) return cb(null, false);

          const address = latestAddresses[i];
          address.hasActivity = true;
          this.storage.storeAddress(address, err => {
            return cb(err, true);
          });
        }
      );
    });
  }

  _store(wallet, address, cb, checkSync = false, forceSync = false) {
    const stoAddress = _.clone(address);
    ChainService.addressToStorageTransform(wallet.chain, wallet.network, stoAddress);
    this.storage.storeAddressAndWallet(wallet, stoAddress, (err, isDuplicate) => {
      if (err) return cb(err);
      this.syncWallet(
        wallet,
        err2 => {
          if (err2) {
            this.logw('Error syncing v8 addresses:', err2);
          }
          return cb(null, isDuplicate);
        },
        !checkSync,
        null,
        forceSync
      );
    });
  }

  /**
   * Creates a new address.
   * @param {Object} opts
   * @param {Boolean} [opts.ignoreMaxGap=false] - Ignore constraint of maximum number of consecutive addresses without activity
   * @param {Boolean} opts.noCashAddr (do not use cashaddr, only for backwards compat)
   * @returns {Address} address
   */
  createAddress(opts, cb) {
    opts = opts || {};

    const createNewAddress = (wallet, cb) => {
      let address;
      try {
        address = wallet.createAddress(!!opts.isChange);
      } catch (e) {
        this.logw('Error creating address:', e);
        return cb('Bad xPub');
      }

      this._store(
        wallet,
        address,
        (err, duplicate) => {
          if (err) return cb(err);
          if (duplicate) return cb(null, address);
          if (wallet.chain == 'bch' && opts.noCashAddr) {
            address = _.cloneDeep(address);
            address.address = BCHAddressTranslator.translate(address.address, 'copay');
          }

          this._notify(
            'NewAddress',
            {
              address: address.address
            },
            () => {
              return cb(null, address);
            }
          );
        }
        // No sync check here: it reads every address of the wallet. getBalance does it.
      );
    };

    const getFirstAddress = (wallet, cb) => {
      this.storage.fetchAddressesPage(this.walletId, { limit: 1 }, (err, addresses) => {
        if (err) return cb(err);
        if (addresses?.length) {
          const x = addresses[0];
          ChainService.addressFromStorageTransform(wallet.chain, wallet.network, x);
          return cb(null, x);
        }
        return createNewAddress(wallet, cb);
      });
    };

    this.getWallet({ doNotMigrate: opts.doNotMigrate }, (err, wallet: Wallet) => {
      if (err) return cb(err);

      if (ChainService.isSingleAddress(wallet.chain)) {
        opts.ignoreMaxGap = true;
        opts.singleAddress = true;
      }

      this._canCreateAddress(opts.ignoreMaxGap || opts.singleAddress || wallet.singleAddress, (err, canCreate) => {
        if (err) return cb(err);
        if (!canCreate) return cb(Errors.MAIN_ADDRESS_GAP_REACHED);

        this._runLocked(
          cb,
          cb => {
            this.getWallet({ doNotMigrate: opts.doNotMigrate }, (err, wallet: Wallet) => {
              if (err) return cb(err);
              if (!wallet.isComplete()) return cb(Errors.WALLET_NOT_COMPLETE);
              if (wallet.scanStatus == 'error') return cb(Errors.WALLET_NEED_SCAN);

              const createFn = opts.singleAddress || wallet.singleAddress ? getFirstAddress : createNewAddress;
              return createFn(wallet, (err, address) => {
                if (err) {
                  return cb(err);
                }
                return cb(err, address);
              });
            });
          },
          10 * 1000
        );
      });
    });
  }

  /**
   * Get all addresses.
   * @returns {Address[]}
   */

  getAddresses(opts: GetAddressesOpts, cb) {
    opts = opts || {};
    const { noChange, addresses: only, reverse, skip, limit } = opts;
    this.storage.fetchAddressesPage(this.walletId, { noChange, addresses: only, reverse, skip, limit }, (err, addresses) => {
      if (err) return cb(err);

      this.getWallet({}, (err, wallet: Wallet) => {
        if (err) return cb(err);
        for (const x of addresses!) {
          ChainService.addressFromStorageTransform(wallet.chain, wallet.network, x);
        }
        return cb(null, addresses);
      });
    });

  }

  /**
   * Verifies that a given message was actually sent by an authorized copayer.
   * @param {Object} opts
   * @param {string} opts.message - The message to verify.
   * @param {string} opts.signature - The signature of message to verify.
   * @returns {truthy} The result of the verification.
   */
  verifyMessageSignature(opts, cb) {
    if (!checkRequired(opts, ['message', 'signature'], cb)) return;

    this.getWallet({}, (err, wallet: Wallet) => {
      if (err) return cb(err);

      const copayer = wallet.getCopayer(this.copayerId)!;

      const isValid = !!this._getSigningKey(opts.message, opts.signature, copayer.requestPubKeys);
      return cb(null, isValid);
    });
  }

  _getBlockchainExplorer(chain, network): V8 | undefined {
    let opts: Partial<{
      provider: string;
      chain: string;
      network: string;
      userAgent: string;
    }> = {};

    let provider;

    // blockchainExplorerOpts has lowercased fields
    chain = chain.toLowerCase();

    if (this.blockchainExplorer) return this.blockchainExplorer;
    if (this.blockchainExplorerOpts) {
      // chain and network can come from a request: look up own keys only, and copy what's found
      //  so the configured options (or an inherited object such as Object.prototype) are never written to
      const chainNetworkOpts = Utils.getOwn(Utils.getOwn(this.blockchainExplorerOpts, chain), network);
      const networkOpts = Utils.getOwn(this.blockchainExplorerOpts, network);
      if (chainNetworkOpts) {
        opts = { ...chainNetworkOpts };
        provider = opts.provider;
      } else if (networkOpts) {
        opts = { ...networkOpts };
      }
    }
    opts.provider = provider;
    opts.chain = chain;
    opts.network = Utils.getNetworkName(chain, network);
    opts.userAgent = WalletService.getServiceVersion();
    let bc: V8 | undefined;
    try {
      bc = BlockChainExplorer(opts);
    } catch (ex) {
      this.logw('Could not instantiate blockchain explorer:', ex);
    }
    return bc;
  }

  getUtxosForCurrentWallet(opts, cb) {
    opts = opts || {};

    const utxoKey = utxo => utxo.txid + '|' + utxo.vout;

    let allAddresses,
      allUtxos,
      utxoIndex,
      bc: V8,
      wallet: Wallet,
      blockchainHeight: number;
    async.series(
      [
        next => {
          const useWallet = (err, w) => {
            if (err) return next(err);

            wallet = w;

            if (wallet.scanStatus == 'error') return cb(Errors.WALLET_NEED_SCAN);

            bc = this._getBlockchainExplorer(wallet.chain, wallet.network)!;
            if (!bc) return cb(new Error('Could not get blockchain explorer instance'));
            return next();
          };
          // the balance code passes the wallet it already has
          if (opts.wallet) return useWallet(null, opts.wallet);
          this.getWallet({}, useWallet);
        },
        next => {
          if (Array.isArray(opts.addresses)) {
            allAddresses = opts.addresses;
            return next();
          }

          // even with Grouping we need address for pubkeys and path (see last step)
          this.storage.fetchAddresses(this.walletId, (err, addresses) => {
            for (const x of addresses) {
              ChainService.addressFromStorageTransform(wallet.chain, wallet.network, x);
            }
            allAddresses = addresses;
            if (allAddresses.length == 0) return cb(null, []);

            return next();
          });
        },
        next => {
          return next();
        },
        next => {
          if (!wallet.isComplete()) return next();
          this._getBlockchainHeight(wallet.chain, wallet.network, (err, height, _hash) => {
            if (err) return next(err);
            blockchainHeight = height;
            next();
          });
        },
        next => {
          if (!wallet.isComplete()) return next();

          const dustThreshold = Bitcore_[wallet.chain].Transaction.DUST_AMOUNT;
          const isEscrowPayment = wallet.isZceCompatible() && opts.instantAcceptanceEscrow ? true : false;
          const replaceTxByFee = opts.replaceTxByFee ? true : false;
          bc.getUtxos(
            wallet,
            blockchainHeight,
            (err, utxos) => {
              if (err) return next(err);
              if (utxos.length == 0) return cb(null, []);

              let unusableAddresses: string[] = [];
              if (isEscrowPayment) {
                const unusableUtxos = utxos.filter(utxo => utxo.spent || utxo.address.startsWith('p'));
                unusableAddresses = unusableUtxos.map(utxo => utxo.address);
              }

              allUtxos = utxos.filter(x => x.satoshis >= dustThreshold && !unusableAddresses.includes(x.address));

              return next();
            },
            { includeSpent: isEscrowPayment || replaceTxByFee }
          );
        },
        next => {
          if (!wallet.isComplete() || !wallet.isZceCompatible()) return next();

          // Ensure no UTXOs which originate from addresses that were recently used to fund a currently
          // insufficiently confirmed ZCE-secured payment can be used to fund any subsequent transactions
          // until the ZCE-secured payment (and escrow reclaim tx) receives 11 confirmations.
          // Rationale: https://github.com/bitjson/bch-zce#wallet-utxo-selection

          const bchRollingBlockCheckpointNumber = 10;
          const bchReorgSafeBlockHeight = blockchainHeight - bchRollingBlockCheckpointNumber - 1;
          let lockedAddresses: string[] = [];
          bc.getTransactions(wallet, bchReorgSafeBlockHeight, (err, txs) => {
            if (err) return next(err);
            const unconfirmedZceTxs = txs.filter(tx => tx.category === 'move' && tx.address.startsWith('p'));
            async.each(
              unconfirmedZceTxs,
              (tx: any, next) => {
                this.getCoinsForTx({ txId: tx.txid }, (err, coins) => {
                  if (err) return next(err);
                  const inputAddresses = coins.inputs.map(input => input.address);
                  lockedAddresses = [...lockedAddresses, ...inputAddresses];
                  return next();
                });
              },
              err => {
                if (err) return next(err);
                allUtxos = allUtxos.map(utxo => {
                  if (lockedAddresses.includes(utxo.address)) {
                    utxo.locked = true;
                  }
                  return utxo;
                });
                return next();
              }
            );
          });
        },
        next => {
          utxoIndex = _.keyBy(allUtxos, utxoKey);

          this.getPendingTxs({ numberFormat: opts.numberFormat, wallet }, (err, txps) => {
            if (err) return next(err);

            const lockedInputs = txps.flatMap(t => t.inputs).map(utxoKey);
            for (const input of lockedInputs) {
              if (utxoIndex[input]) {
                utxoIndex[input].locked = true;
              }
            }
            logger.debug(`Got ${lockedInputs.length} locked utxos`);
            return next();
          });
        },
        next => {
          const now = Math.floor(Date.now() / 1000);
          // Fetch latest broadcasted txs and remove any spent inputs from the
          // list of UTXOs returned by the block explorer. This counteracts any out-of-sync
          // effects between broadcasting a tx and getting the list of UTXOs.
          // This is especially true in the case of having multiple instances of the block explorer.
          this.storage.fetchBroadcastedTxs(
            this.walletId,
            {
              minTs: now - 24 * 3600,
              limit: 100
            },
            (err, txs) => {
              if (err) return next(err);
              const spentInputs = txs.flatMap(t => t.inputs).map(utxoKey);
              const txIdArray = opts.inputs?.map(i => i.txid) || [];

              for (const input of spentInputs) {
                if (utxoIndex[input]) {
                  utxoIndex[input].spent = true;
                }
              }
              // except spent inputs of the RBF transaction if it's a replacement
              allUtxos = allUtxos.filter(utxo => {
                return !(
                  (!opts.replaceTxByFee && utxo.spent) ||
                  (utxo.spent && opts.replaceTxByFee && !txIdArray.includes(utxo.txid))
                );
              });
              logger.debug(`Got ${allUtxos.length} usable UTXOs`);
              return next();
            },
            wallet
          );
        },
        next => {
          // Needed for the clients to sign UTXOs
          const addressToPath = _.keyBy(allAddresses, 'address');
          for (const utxo of allUtxos) {
            if (!addressToPath[utxo.address]) {
              if (!opts.addresses) this.logw('Ignored UTXO!: ' + utxo.address);
              continue;
            }
            utxo.path = addressToPath[utxo.address].path;
            utxo.publicKeys = addressToPath[utxo.address].publicKeys;
            utxo.isChange = addressToPath[utxo.address].isChange;
          }
          return next();
        }
      ],
      (err: any) => {
        // TODO`
        if (err && err.statusCode == 404) {
          return this.registerWalletV8(wallet, cb);
        }
        return cb(err, allUtxos);
      }
    );
  }

  /**
   * Returns list of UTXOs
   * @param {Object} opts
   * @param {Array} [opts.addresses] - List of addresses. options. only one address is supported
   * @returns {Array} utxos - List of UTXOs.
   */
  getUtxos(opts, cb) {
    opts = opts || {};

    if (opts.coin) {
      return cb(new ClientError('coins option no longer supported'));
    }

    if (opts.addresses) {
      if (opts.addresses.length > 1) return cb(new ClientError('Addresses option only support 1 address'));

      this.getWallet({}, (err, wallet: Wallet) => {
        if (err) return cb(err);
        console.log('wallet:', wallet.chain, wallet.network);
        const bc = this._getBlockchainExplorer(wallet.chain, wallet.network);
        if (!bc) {
          return cb(new Error('Could not get blockchain explorer instance'));
        }

        const address = opts.addresses[0];
        const A = Bitcore_[wallet.chain].Address;
        let addrObj: { network?: { name?: string } } = {};
        try {
          addrObj = new A(address);
        } catch {
          return cb(null, []);
        }
        if (!Utils.compareNetworks(addrObj.network!.name!.toLowerCase(), wallet.network.toLowerCase(), wallet.chain)) {
          return cb(null, []);
        }

        this._getBlockchainHeight(wallet.chain, wallet.network, (err, height, _hash) => {
          if (err) return cb(err);
          bc.getAddressUtxos(address, height, (err, utxos) => {
            if (err) return cb(err);
            return cb(null, utxos);
          });
        });
      });
    } else {
      this.getUtxosForCurrentWallet({}, cb);
    }
  }

  /**
   * Returns list of Coins for TX
   * @param {Object} opts
   * @param {string} opts.coin - The coin of the transaction.
   * @param {string} opts.network - the network of the transaction.
   * @param {string} opts.txId - the transaction id.
   * @returns {Obejct} coins - Inputs and Outputs of the transaction.
   */
  getCoinsForTx(opts, cb) {
    this.getWallet({}, (err, wallet: Wallet) => {
      if (!ChainService.isUTXOChain(wallet.chain)) {
        // this prevents old BWC clients to break
        return cb(null, {
          inputs: [],
          outputs: []
        });
      }
      const bc = this._getBlockchainExplorer(wallet.chain, wallet.network);
      if (!bc) {
        return cb(new Error('Could not get blockchain explorer instance'));
      }

      bc.getCoinsForTx(opts.txId, (err, coins) => {
        if (err) return cb(err);
        return cb(null, coins);
      });
    });
  }

  /**
   * Get wallet balance.
   * @param {Object} opts
   * @returns {Object} balance - Total amount & locked amount.
   */

  getBalance(opts, cb) {
    opts = opts || {};

    if (opts.coin) {
      return cb(new ClientError('coin is not longer supported in getBalance'));
    }
    let wallet = opts.wallet;

    const setWallet = cb1 => {
      if (wallet) return cb1();
      this.getWallet({}, (err, ret) => {
        if (err) return cb(err);
        wallet = ret;
        return cb1(null, wallet);
      });
    };

    setWallet(() => {
      if (!wallet.isComplete()) {
        const emptyBalance = {
          totalAmount: 0,
          lockedAmount: 0,
          totalConfirmedAmount: 0,
          lockedConfirmedAmount: 0,
          availableAmount: 0,
          availableConfirmedAmount: 0
        };
        return cb(null, emptyBalance);
      }

      this.syncWallet(wallet, err => {
        if (err) return cb(err);
        return ChainService.getWalletBalance(this, wallet, opts, cb);
      });
    });
  }

  /**
   * Get wallet balance at a specific time.
   * @param {Object} opts
   * @param {string} opts.time - Date or time accepted by the bitcore-node API.
   * @returns {Object} balance - The chain-state provider balance at the requested time.
   */
  getBalanceAtTime(opts, cb) {
    opts = opts || {};
    if (!opts.time) {
      return cb(new ClientError('time is required in getBalanceAtTime'));
    }
    let wallet = opts.wallet;

    const setWallet = cb1 => {
      if (wallet) return cb1();
      this.getWallet({}, (err, ret) => {
        if (err) return cb(err);
        wallet = ret;
        return cb1(null, wallet);
      });
    };

    setWallet(() => {
      if (!wallet.isComplete()) {
        return cb(null, { confirmed: 0, unconfirmed: 0, balance: 0 });
      }

      this.syncWallet(wallet, err => {
        if (err) return cb(err);
        const bc = this._getBlockchainExplorer(wallet.chain, wallet.network);
        if (!bc) {
          return cb(new Error('Could not get blockchain explorer instance'));
        }
        return bc.getBalanceAtTime({ ...wallet, tokenAddress: opts.tokenAddress }, opts.time, cb);
      });
    });
  }

  /**
   * Return info needed to send all funds in the wallet
   * @param {Object} opts
   * @param {number} opts.feeLevel[='normal'] - Optional. Specify the fee level for this TX ('priority', 'normal', 'economy', 'superEconomy') as defined in Defaults.FEE_LEVELS.
   * @param {number} opts.feePerKb - Optional. Specify the fee per KB for this TX (in satoshi).
   * @param {string} opts.excludeUnconfirmedUtxos[=false] - Optional. Do not use UTXOs of unconfirmed transactions as inputs
   * @param {string} opts.returnInputs[=false] - Optional. Return the list of UTXOs that would be included in the tx.
   * @param {string} opts.usePayPro[=false] - Optional. Use fee estimation for paypro
   * @param {string} opts.from - Optional. Specify the sender ETH address.
   * @returns {Object} sendMaxInfo
   */
  getSendMaxInfo(opts, cb) {
    opts = opts || {};

    this.getWallet({}, (err, wallet: Wallet) => {
      if (err) return cb(err);

      const feeArgs = boolToNum(!!opts.feeLevel) + boolToNum(_.isNumber(opts.feePerKb));
      if (feeArgs > 1) return cb(new ClientError('Only one of feeLevel/feePerKb can be specified'));

      if (feeArgs == 0) {
        opts.feeLevel = 'normal';
      }

      const feeLevels = Defaults.FEE_LEVELS[wallet.chain];
      if (opts.feeLevel) {
        if (!feeLevels.some(lvl => lvl.name === opts.feeLevel))
          return cb(new ClientError('Invalid fee level. Valid values are ' + feeLevels.map(lvl => lvl.name).join(', ')));
      }

      if (Utils.isNumber(opts.feePerKb)) {
        if (opts.feePerKb < Defaults.MIN_FEE_PER_KB || opts.feePerKb > Defaults.MAX_FEE_PER_KB[wallet.chain])
          return cb(new ClientError('Invalid fee per KB'));
      }

      return ChainService.getWalletSendMaxInfo(this, wallet, opts, cb);
    });
  }

  async _sampleFeeLevels(chain: string, network:string, points: number[], opts?: { txType?: number }) {
    opts = opts || {};
    const bc = this._getBlockchainExplorer(chain, network);
    if (!bc) throw new Error('Could not get blockchain explorer instance');
    const result: { [nbBlocks: number]: number } = {};
    const estimateFee = util.promisify(bc.estimateFee).bind(bc);
    try {
      for (const nbBlocks of points) {
        const feeResult: number = await estimateFee({ chain, network, nbBlocks, ...opts });
        result[nbBlocks] = feeResult;
      }
    } catch (err) {
      this.logw('Error estimating fee:', err);
      throw err;
    }

    const failed: number[] = [];
    const levels = Object.fromEntries<number>(
      points.map(p => {
        const feePerKb = Utils.isObject(result) && result[p] && Utils.isNumber(result[p]) ? +result[p] : -1;
        if (feePerKb < 0) failed.push(p);

        // NOTE: ONLY BTC/BCH/DOGE/LTC expect feePerKb to be Bitcoin amounts
        // EVM expects wei, Solana expects Lamports.

        return ChainService.convertFeePerKb(chain, p, feePerKb);
      })
    );

    if (failed.length) {
      const logger = network == 'livenet' ? this.logw : this.logi;
      logger.call(this, 'Could not compute fee estimation in ' + network + ': ' + failed.join(', ') + ' blocks.');
    }

    return { levels, nFailed: failed.length };
  }

  async estimateFee(opts: { chain: string; network: string; nbBlocks: number; txType?: number }) {
    try {
      const bc = this._getBlockchainExplorer(opts.chain, opts.network);
      if (!bc) throw new Error('Could not get blockchain explorer instance');
      
      const result = await util.promisify(bc.estimateFee).call(bc, opts);
      return result;
    } catch (err) {
      this.logw('Error estimating fee:', err);
      throw err;
    }
  }

  async estimatePriorityFee(opts: { chain: string; network: string; percentile?: number }) {
    try {
      const bc = this._getBlockchainExplorer(opts.chain, opts.network);
      if (!bc) throw new Error('Could not get blockchain explorer instance');
      
      opts.percentile = opts.percentile ?? Defaults.DEFAULT_PRIORITY_PERCENTILE;
      const result = await util.promisify(bc.estimatePriorityFee).call(bc, opts);
      return result;
    } catch (err) {
      this.logw('Error estimating priority fee:', err);
      throw err;
    }
  }

  /**
   * Returns fee levels for the current state of the network.
   * @returns {Object} feeLevels - A list of fee levels & associated amount per kB in satoshi.
   */
  getFeeLevels(opts: {
    /**
     * @deprecated Use chain instead. Legacy wallets use coin
     * The coin to estimate fee levels from.
     */
    coin?: string;
    /** The chain to estimate fee levels from. Optional because legacy wallets don't have chain */
    chain?: string;
    /** Network to estimate fee levels from. */
    network?: string;
    /** The transaction type for fee calculation (EVM only) */
    txType?: string;
  }, cb) {
    opts = opts || {};

    opts.chain = opts.chain || Defaults.CHAIN;
    if (!Utils.checkValueInCollection(opts.chain, Constants.CHAINS)) return cb(new ClientError('Invalid chain'));

    opts.network = Utils.getNetworkName(opts.chain, opts.network) || 'livenet';
    if (!Utils.checkValueInCollection(opts.network, Constants.NETWORKS[opts.chain])) return cb(new ClientError('Invalid network'));

    if (!CWCUtils.isEvmChain(opts.chain) || opts.txType != '2') {
      // Normalize so the cache isn't polluted/duplicated with non-EVM/inferred txTypes.
      // EVM: txType='0' is the same as txType=undefined (inferred default), so normalize to undefined.
      // XRP: supports txType, but it doesn't affect fee esimates, so we ignore it.
      opts.txType = undefined; 
    }

    const cacheKey = 'feeLevel:' + opts.chain + ':' + opts.network + (opts.txType ? ':txType-' + opts.txType : '');

    this.storage.checkAndUseGlobalCache(cacheKey, Defaults.FEE_LEVEL_CACHE_DURATION, async (cacheErr, cacheValues, expiredCacheValues) => {
      if (cacheErr) return cb(cacheErr);
      if (cacheValues) return cb(null, cacheValues, true);

      try {
        const feeLevels = Defaults.FEE_LEVELS[opts.chain!];

        /*
        if (opts.chain === 'doge') {
          const defaultDogeFeeLevels = feeLevels[0];
          const result: {
            feePerKb?: number;
            nbBlocks?: number;
            level: string;
          } = {
            level: defaultDogeFeeLevels.name,
            nbBlocks: defaultDogeFeeLevels.nbBlocks,
            feePerKb: defaultDogeFeeLevels.defaultValue
          };
          return cb(null, [result]);
        }
        */

        const samplePoints = () => {
          const uniqify = (arr: number[]) => Array.from(new Set(arr));
          const definedPoints = uniqify(feeLevels.map(lvl => lvl.nbBlocks));
          return uniqify(
            definedPoints.flatMap((p: number) => {
              return Utils.range(p, p + Defaults.FEE_LEVELS_FALLBACK + 1);
            })
          );
        };

        const getFeeLevel = (feeSamples, level, n, fallback) => {
          let result;

          if (feeSamples[n] >= 0) {
            result = {
              nbBlocks: n,
              feePerKb: feeSamples[n]
            };
          } else {
            if (fallback > 0) {
              result = getFeeLevel(feeSamples, level, n + 1, fallback - 1);
            } else {
              result = {
                feePerKb: level.defaultValue,
                nbBlocks: null
              };
            }
          }
          return result;
        };

        // We only care about EVM txType (0/legacy or 2/EIP-1559).
        // XRP also uses txType but it's a non-numeric string.
        // At this time, XRP's txType has no effect on fee estimation, so we can ignore it.
        const txType = ['0', '2'].some(x => x == opts.txType) ? Number(opts.txType) : undefined;
        let feeSamples;
        let nFailed: number | undefined;
        let err: Error;
        try {
          ({ levels: feeSamples, nFailed } = await this._sampleFeeLevels(opts.chain!, opts.network!, samplePoints(), { txType }));
        } catch (e) {
          err = e;
          if (expiredCacheValues) {
            this.logw('##  There was an error estimating fees. Using old cached values. Error:', err);
            return cb(null, expiredCacheValues, true);
          }
        }

        const values = feeLevels.map(level => {
          const result: {
            feePerKb?: number;
            nbBlocks?: number | null;
            level: string;
          } = {
            level: level.name
          };
          if (err) {
            result.feePerKb = level.defaultValue;
            result.nbBlocks = null;
          } else {
            const feeLevel = getFeeLevel(feeSamples, level, level.nbBlocks, Defaults.FEE_LEVELS_FALLBACK);
            result.feePerKb = +(feeLevel.feePerKb * (level.multiplier || 1)).toFixed(0);
            result.nbBlocks = feeLevel.nbBlocks;
          }
          return result;
        });

        // Ensure monotonically decreasing values
        for (let i = 1; i < values.length; i++) {
          values[i].feePerKb = Math.min(values[i].feePerKb, values[i - 1].feePerKb);
        }

        if (nFailed !== undefined && nFailed > 0) {
          this.logw('Not caching default values. Failed: ' + nFailed);
          return cb(null, values);
        }

        this.storage.storeGlobalCache(cacheKey, values, err => {
          if (err) {
            this.logw('Could not store fee level cache:', err);
          }
          return cb(null, values);
        });
      } catch (err) {
        return cb(err);
      }
    });
  }

  _canCreateTx(cb) {
    this.storage.fetchLastTxs(this.walletId, this.copayerId, 5 + Defaults.BACKOFF_OFFSET, (err, txs) => {
      if (err) return cb(err);

      if (!txs.length) return cb(null, true);

      const lastRejections = _.takeWhile(txs, {
        status: 'rejected'
      });

      const exceededRejections = lastRejections.length - Defaults.BACKOFF_OFFSET;
      if (exceededRejections <= 0) return cb(null, true);

      const lastTxTs = txs[0].createdOn;
      const now = Math.floor(Date.now() / 1000);
      const timeSinceLastRejection = now - lastTxTs;
      const backoffTime = Defaults.BACKOFF_TIME;

      if (timeSinceLastRejection <= backoffTime)
        this.logd('Not allowing to create TX: timeSinceLastRejection/backoffTime', timeSinceLastRejection, backoffTime);

      return cb(null, timeSinceLastRejection > backoffTime);
    });
  }

  _validateOutputs(opts, wallet) {
    if (_.isEmpty(opts.outputs)) return new ClientError('No outputs were specified');

    for (let i = 0; i < opts.outputs.length; i++) {
      const output = opts.outputs[i];
      output.valid = false;

      if (ChainService.isUTXOChain(wallet.chain) && output.script) {
        const error = ChainService.checkScriptOutput(wallet.chain, output);
        if (error) return error;
        output.valid = true;
      } else {
        try {
          ChainService.validateAddress(wallet, output.toAddress, opts);
        } catch (addrErr) {
          return addrErr;
        }

        if (!checkRequired(output, ['toAddress', 'amount'])) {
          return new ClientError('Argument missing in output #' + (i + 1) + '.');
        }

        if (!ChainService.checkValidTxAmount(wallet.chain, output)) {
          return new ClientError('Invalid amount');
        }

        const error = ChainService.checkDust(wallet.chain, output, opts);
        if (error) return error;
        output.valid = true;
      }
    }
    return null;
  }

  _validateAndSanitizeTxOpts(wallet, opts, cb) {
    const gasFeeFields = ['gasPrice', 'maxGasFee', 'priorityGasFee'];
    const hasGasFeeOverride = gasFeeFields.some(key => opts[key] != null);
    if (hasGasFeeOverride) {
      if (!Constants.EVM_CHAINS[wallet.chain.toUpperCase()]) {
        return cb(new ClientError('Gas fee overrides are only supported for EVM chains'));
      }
      for (const key of gasFeeFields) {
        if (opts[key] != null && (!Number.isSafeInteger(opts[key]) || opts[key] <= 0)) {
          return cb(new ClientError(`${key} must be a positive safe integer in wei`));
        }
      }
      if (opts.gasPrice != null && Number(opts.txType || 0) !== 0) {
        return cb(new ClientError('gasPrice requires a type 0 transaction'));
      }
      if ((opts.maxGasFee != null || opts.priorityGasFee != null) && Number(opts.txType) !== 2) {
        return cb(new ClientError('maxGasFee and priorityGasFee require a type 2 transaction'));
      }
      if ((opts.maxGasFee != null) !== (opts.priorityGasFee != null)) {
        return cb(new ClientError('maxGasFee and priorityGasFee must be supplied together'));
      }
      if (opts.priorityGasFee > opts.maxGasFee) {
        return cb(new ClientError('priorityGasFee must not exceed maxGasFee'));
      }
      if (opts.feePerKb != null || opts.fee != null) {
        return cb(new ClientError('Gas fee overrides cannot be combined with feePerKb or fee'));
      }
      // sendMax calculates its amount before getFee, using a separate fee estimate.
      if (opts.sendMax) {
        return cb(new ClientError('Gas fee overrides are not supported with sendMax'));
      }
    }
    async.series(
      [
        next => {
          const feeArgs =
            boolToNum(!!opts.feeLevel) + boolToNum(Utils.isNumber(opts.feePerKb)) + boolToNum(Utils.isNumber(opts.fee));
          if (feeArgs > 1) return next(new ClientError('Only one of feeLevel/feePerKb/fee can be specified'));

          if (feeArgs == 0 && !hasGasFeeOverride) {
            opts.feeLevel = 'normal';
          }

          const feeLevels = Defaults.FEE_LEVELS[wallet.chain];
          if (opts.feeLevel) {
            if (!feeLevels.some(lvl => lvl.name === opts.feeLevel))
              return next(
                new ClientError('Invalid fee level. Valid values are ' + feeLevels.map(lvl => lvl.name).join(', '))
              );
          }

          // An explicit gas fee determines the price, not the named fee level.
          if (hasGasFeeOverride) {
            delete opts.feeLevel;
          }

          const error = ChainService.checkUtxos(wallet.chain, opts);
          if (error) {
            if (Array.isArray(opts.inputs)) return next(Errors.INSUFFICIENT_FUNDS);
            return next(new ClientError('fee can only be set when inputs are specified'));
          }
          next();
        },
        next => {
          if (wallet.singleAddress && opts.changeAddress)
            return next(new ClientError('Cannot specify change address on single-address wallet'));
          next();
        },

        next => {
          if (!opts.sendMax) return next();
          if (!Array.isArray(opts.outputs) || opts.outputs.length > 1) {
            return next(new ClientError('Only one output allowed when sendMax is specified'));
          }
          if (Utils.isNumber(opts.outputs[0].amount))
            return next(new ClientError('Amount is not allowed when sendMax is specified'));
          if (Utils.isNumber(opts.fee))
            return next(
              new ClientError('Fee is not allowed when sendMax is specified (use feeLevel/feePerKb instead)')
            );

          this.getSendMaxInfo(
            {
              feeLevel: opts.feeLevel,
              feePerKb: opts.feePerKb,
              excludeUnconfirmedUtxos: !!opts.excludeUnconfirmedUtxos,
              returnInputs: true,
              numSignatures: opts.numSignatures,
              txType: opts.txType
            },
            (err, info) => {
              if (err) return next(err);
              if (Array.isArray(info.inputs) && !info.inputs.length) return next(Errors.INSUFFICIENT_FUNDS);
              opts.outputs[0].amount = info.amount;
              opts.inputs = info.inputs;
              return next();
            }
          );
        },
        next => {
          const validationError = this._validateOutputs(opts, wallet);
          if (validationError) {
            return next(validationError);
          }
          next();
        },
        next => {
          // check outputs are on 'copay' format for BCH
          if (wallet.chain != 'bch') return next();
          if (!opts.noCashAddr) return next();

          // TODO remove one cashaddr is used internally (noCashAddr flag)?
          opts.origAddrOutputs = opts.outputs.map(x => {
            const ret: {
              toAddress?: string;
              amount?: number;
              message?: string;
              script?: string;
            } = {
              toAddress: x.toAddress,
              amount: x.amount
            };
            if (x.message) ret.message = x.message;
            if (x.script) ret.script = x.script;

            return ret;
          });
          opts.returnOrigAddrOutputs = false;
          for (const x of opts.outputs) {
            if (!x.toAddress) continue;

            let newAddr;
            try {
              newAddr = Bitcore_['bch'].Address(x.toAddress).toLegacyAddress();
            } catch (e) {
              return next(e);
            }
            if (x.txAddress != newAddr) {
              x.toAddress = newAddr;
              opts.returnOrigAddrOutputs = true;
            }
          }
          next();
        }
      ],
      cb
    );
  }

  _getFeePerKb(wallet, opts, cb) {
    if (Utils.isNumber(opts.feePerKb)) return cb(null, opts.feePerKb);
    this.getFeeLevels(
      {
        chain: wallet.chain,
        network: wallet.network
      },
      (err, levels) => {
        if (err) return cb(err);
        const level = levels.find(l => l.level === opts.feeLevel);
        if (!level) {
          const msg = `Could not compute fee for "${opts.feeLevel}" level`;
          this.logw(msg);
          return cb(new ClientError(msg));
        }
        return cb(null, level.feePerKb);
      }
    );
  }

  _getTransactionCount(wallet, address, cb) {
    const bc = this._getBlockchainExplorer(wallet.chain, wallet.network);
    if (!bc) return cb(new Error('Could not get blockchain explorer instance'));
    bc.getTransactionCount(address, (err, nonce) => {
      if (err) {
        this.logw('Error estimating nonce:', err);
        return cb(err);
      }
      return cb(null, nonce);
    });
  }

  getNonce(opts) {
    const bc = this._getBlockchainExplorer(opts.chain || opts.coin || Defaults.EVM_CHAIN, opts.network);
    return new Promise((resolve, reject) => {
      if (!bc) return reject(new Error('Could not get blockchain explorer instance'));
      bc.getTransactionCount(opts.address, (err, nonce) => {
        if (err) {
          this.logw('Error estimating nonce:', err);
          return reject(err);
        }
        return resolve(nonce);
      });
    });
  }

  estimateGas(opts) {
    const bc = this._getBlockchainExplorer(opts.chain || opts.coin || Defaults.EVM_CHAIN, opts.network);
    return new Promise((resolve, reject) => {
      if (!bc) return reject(new Error('Could not get blockchain explorer instance'));
      bc.estimateGas(opts, (err, gasLimit) => {
        if (err) {
          this.logw('Error estimating gas limit:', err);
          return reject(err);
        }
        return resolve(gasLimit);
      });
    });
  }

  getMultisigContractInstantiationInfo(opts) {
    const bc = this._getBlockchainExplorer(opts.chain || Defaults.EVM_CHAIN, opts.network);
    return new Promise((resolve, reject) => {
      if (!bc) return reject(new Error('Could not get blockchain explorer instance'));
      bc.getMultisigContractInstantiationInfo(opts, (err, contractInstantiationInfo) => {
        if (err) {
          this.logw('Error getting contract instantiation info:', err);
          return reject(err);
        }
        return resolve(contractInstantiationInfo);
      });
    });
  }

  getMultisigContractInfo(opts) {
    const bc = this._getBlockchainExplorer(opts.chain || Defaults.EVM_CHAIN, opts.network);
    return new Promise((resolve, reject) => {
      if (!bc) return reject(new Error('Could not get blockchain explorer instance'));
      bc.getMultisigContractInfo(opts, (err, contractInfo) => {
        if (err) {
          this.logw('Error getting contract instantiation info:', err);
          return reject(err);
        }
        return resolve(contractInfo);
      });
    });
  }

  getTokenContractInfo(opts) {
    const bc = this._getBlockchainExplorer(opts.chain || Defaults.EVM_CHAIN, opts.network);
    return new Promise((resolve, reject) => {
      if (!bc) return reject(new Error('Could not get blockchain explorer instance'));
      bc.getTokenContractInfo(opts, (err, contractInfo) => {
        if (err) {
          this.logw('Error getting contract info:', err);
          return reject(err);
        }
        return resolve(contractInfo);
      });
    });
  }

  /**
   * Get ERC20 token allowance for a given owner/spender pair.
   * @param {Object} opts
   * @param {string} opts.chain - EVM chain name (e.g. 'eth', 'matic')
   * @param {string} opts.network - Network name (e.g. 'mainnet', 'sepolia')
   * @param {string} opts.tokenAddress - Token contract address
   * @param {string} opts.ownerAddress - Token owner address
   * @param {string} opts.spenderAddress - Spender contract address
   * @returns {Promise<number>} Token allowance amount
   */
  getTokenAllowance(opts) {
    if (!checkRequired(opts, ['chain', 'network', 'tokenAddress', 'ownerAddress', 'spenderAddress'])) {
      return Promise.reject(new ClientError('getTokenAllowance request missing arguments'));
    }
    const bc = this._getBlockchainExplorer(opts.chain, opts.network);
    return new Promise((resolve, reject) => {
      if (!bc) return reject(new Error('Could not get blockchain explorer instance'));
      bc.getTokenAllowance(opts, (err, allowance) => {
        if (err) {
          this.logw('Error getting token allowance:', err);
          return reject(err);
        }
        return resolve(allowance);
      });
    });
  }

  /**
   * Get Aave user account data (health factor, collateral, debt, etc.).
   * @param {Object} opts
   * @param {string} opts.chain - EVM chain name (e.g. 'eth', 'matic')
   * @param {string} opts.network - Network name (e.g. 'mainnet', 'sepolia')
   * @param {string} opts.address - User wallet address
   * @param {string} [opts.version='v3'] - Aave protocol version ('v2' or 'v3')
   * @returns {Promise<Object>} Aave account data (totalCollateralBase, totalDebtBase, healthFactor, etc.)
   */
  getAaveUserAccountData(opts) {
    if (!checkRequired(opts, ['chain', 'network', 'address'])) {
      return Promise.reject(new ClientError('getAaveUserAccountData request missing arguments'));
    }
    if (opts.version && !['v2', 'v3'].includes(opts.version)) {
      return Promise.reject(new ClientError('Invalid Aave version. Supported: v2, v3'));
    }
    const bc = this._getBlockchainExplorer(opts.chain, opts.network);
    return new Promise((resolve, reject) => {
      if (!bc) return reject(new Error('Could not get blockchain explorer instance'));
      bc.getAaveUserAccountData(opts, (err, accountData) => {
        if (err) {
          this.logw('Error getting Aave user account data:', err);
          return reject(err);
        }
        return resolve(accountData);
      });
    });
  }

  /**
   * Get Aave reserve data (variable borrow rate, etc.).
   * @param {Object} opts
   * @param {string} opts.chain - EVM chain name (e.g. 'eth', 'matic')
   * @param {string} opts.network - Network name (e.g. 'mainnet', 'sepolia')
   * @param {string} opts.asset - Reserve asset token address
   * @param {string} [opts.version='v3'] - Aave protocol version ('v2' or 'v3')
   * @returns {Promise<Object>} Aave reserve data (currentVariableBorrowRate, etc.)
   */
  getAaveReserveData(opts) {
    if (!checkRequired(opts, ['chain', 'network', 'asset'])) {
      return Promise.reject(new ClientError('getAaveReserveData request missing arguments'));
    }
    if (opts.version && !['v2', 'v3'].includes(opts.version)) {
      return Promise.reject(new ClientError('Invalid Aave version. Supported: v2, v3'));
    }
    const bc = this._getBlockchainExplorer(opts.chain, opts.network);
    return new Promise((resolve, reject) => {
      if (!bc) return reject(new Error('Could not get blockchain explorer instance'));
      bc.getAaveReserveData(opts, (err, reserveData) => {
        if (err) {
          this.logw('Error getting Aave reserve data:', err);
          return reject(err);
        }
        return resolve(reserveData);
      });
    });
  }

  /**
   * Get Aave reserve token addresses (aToken, variableDebtToken, etc.).
   * @param {Object} opts
   * @param {string} opts.chain - EVM chain name (e.g. 'eth', 'matic')
   * @param {string} opts.network - Network name (e.g. 'mainnet', 'sepolia')
   * @param {string} opts.asset - Reserve asset token address
   * @param {string} [opts.version='v3'] - Aave protocol version ('v2' or 'v3')
   * @returns {Promise<Object>} Aave reserve token addresses (variableDebtTokenAddress, etc.)
   */
  getAaveReserveTokensAddresses(opts) {
    if (!checkRequired(opts, ['chain', 'network', 'asset'])) {
      return Promise.reject(new ClientError('getAaveReserveTokensAddresses request missing arguments'));
    }
    if (opts.version && !['v2', 'v3'].includes(opts.version)) {
      return Promise.reject(new ClientError('Invalid Aave version. Supported: v2, v3'));
    }
    const bc = this._getBlockchainExplorer(opts.chain, opts.network);
    return new Promise((resolve, reject) => {
      if (!bc) return reject(new Error('Could not get blockchain explorer instance'));
      bc.getAaveReserveTokensAddresses(opts, (err, tokensAddresses) => {
        if (err) {
          this.logw('Error getting Aave reserve tokens addresses:', err);
          return reject(err);
        }
        return resolve(tokensAddresses);
      });
    });
  }

  getMultisigTxpsInfo(opts) {
    const bc = this._getBlockchainExplorer(opts.chain || Defaults.EVM_CHAIN, opts.network);
    return new Promise((resolve, reject) => {
      if (!bc) return reject(new Error('Could not get blockchain explorer instance'));
      bc.getMultisigTxpsInfo(opts, (err, multisigTxpsInfo) => {
        if (err) {
          this.logw('Error getting contract txps hash:', err);
          return reject(err);
        }
        return resolve(multisigTxpsInfo);
      });
    });
  }

  createTx(opts, cb) {
    this._createTx(opts, (err, txp) => {
      if (err) return cb(err);
      if (opts.numberFormat) {
        txp = TxProposal.formatNumbers(txp, opts.numberFormat);
      }
      return cb(null, txp);
    });
  }


  /**
   * Creates a new transaction proposal.
   * @param {Object} opts
   * @param {string} opts.txProposalId - Optional. If provided it will be used as this TX proposal ID. Should be unique in the scope of the wallet.
   * @param {String} opts.coin - tx coin.
   * @param {String} opts.chain - tx chain.
   * @param {Array} opts.outputs - List of outputs.
   * @param {string} opts.outputs[].toAddress - Destination address.
   * @param {number} opts.outputs[].amount - Amount to transfer in satoshi.
   * @param {string} opts.outputs[].message - A message to attach to this output.
   * @param {string} opts.message - A message to attach to this transaction.
   * @param {number} opts.feeLevel[='normal'] - Optional. Specify the fee level for this TX ('priority', 'normal', 'economy', 'superEconomy') as defined in Defaults.FEE_LEVELS.
   * @param {number} opts.feePerKb - Optional. Specify the fee per KB for this TX (in satoshi).
   * @param {string} opts.changeAddress - Optional. Use this address as the change address for the tx. The address should belong to the wallet. In the case of singleAddress wallets, the first main address will be used.
   * @param {Boolean} opts.sendMax - Optional. Send maximum amount of funds that make sense under the specified fee/feePerKb conditions. (defaults to false).
   * @param {string} opts.payProUrl - Optional. Paypro URL for peers to verify TX
   * @param {Boolean} opts.excludeUnconfirmedUtxos[=false] - Optional. Do not use UTXOs of unconfirmed transactions as inputs
   * @param {Boolean} opts.dryRun[=false] - Optional. Simulate the action but do not change server state.
   * @param {Array} opts.inputs - Optional. Inputs for this TX
   * @param {Array} opts.txpVersion - Optional. Version for TX Proposal (current = 4, only =3 allowed).
   * @param {number} opts.fee - Optional. Use an fixed fee for this TX (only when opts.inputs is specified)
   * @param {Boolean} opts.noShuffleOutputs - Optional. If set, TX outputs won't be shuffled. Defaults to false
   * @param {Boolean} opts.noCashAddr - do not use cashaddress for bch
   * @param {Boolean} opts.signingMethod[=ecdsa] - do not use cashaddress for bch
   * @param {string} opts.tokenAddress - optional. ERC20 Token Contract Address
   * @param {string} opts.multisigContractAddress - optional. MULTISIG ETH Contract Address
   * @param {Boolean} opts.isTokenSwap - Optional. To specify if we are trying to make a token swap
   * @param {Boolean} opts.enableRBF - Optional. enable BTC Replace By Fee
   * @param {Boolean} opts.replaceTxByFee - Optional. Ignore locked utxos check ( used for replacing a transaction designated as RBF)
   * @param {number} opts.txType - Optional. Type of EVM transaction
   * @param {number} opts.gasPrice - Optional. Type 0 gas price in wei. Overrides feeLevel; incompatible with fee/feePerKb/sendMax.
   * @param {number} opts.maxGasFee - Optional. Type 2 maximum fee per gas in wei; requires priorityGasFee.
   * @param {number} opts.priorityGasFee - Optional. Positive type 2 priority fee per gas in wei; requires maxGasFee and must not exceed it. Gas fee overrides cannot be used with fee/feePerKb/sendMax.
   * @param {number} opts.gasLimitBuffer - Optional. Percentage of buffer to add to the gasLimit
   * @param {number} opts.priorityFeePercentile - Optional. Percentile of targeted priority fee rate
   * @param {Boolean} opts.multiTx - Optional. Proposal will create multiple transactions
   * @param {string} opts.blockHash - Optional. Recent Solana Blockhash
   * @param {number} opts.blockHeight - Optional.  Recent Solana Slot
   * @param {string} opts.nonceAddress - Optional. Address of the senders nonceAccount
   * @param {string} opts.category - Optional. Type transaction [treansfer (default*), create account, create spl account )
   * @param {Object} opts.fromKeyPair - Optional. Keypair to create an account
   * @param {number} opts.priorityFee - Optional. Percentile of targeted priority fee rate
   * @param {number} opts.computeUnits - Optional. Amount of allocated compute units
   * @param {string} opts.memo - Optional. Solana transaction memo
   * @param {number} opts.decimals - Optional. Numbet of decimal of a desited token
   * @param {string} opts.fromAta - Optional. ATA addres of the sender (Solana)
   * @param {number} opts.numSignatures - Optional. Number of signatures required for the transation. For Solana fee calculation.
   * @param {Boolean} opts.refreshOnPublish - Optional. Allows publish function to refresh txp data
   * @returns {TxProposal} Transaction proposal. outputs address format will use the same format as inpunt.
   */
  private _createTx(opts, cb) {
    opts = opts ? _.clone(opts) : {};

    const { outputs, sendMax } = opts;
    if (!Array.isArray(outputs) || outputs.length === 0) {
      return cb(new ClientError('No outputs were specified'));
    }

    for (const [index, output] of outputs.entries()) {
      if (!Utils.isPlainObject(output)) {
        return cb(new ClientError(`Invalid output #${index + 1}`));
      }
      const { toAddress, script, amount } = output;
      if (script != null && typeof script !== 'string') {
        return cb(Errors.SCRIPT_TYPE);
      }
      // The chain validates script contents, and sendMax fills in the amount later.
      if (!(typeof toAddress === 'string' || (toAddress == null && script))) {
        return cb(new ClientError(`Invalid destination in output #${index + 1}`));
      }
      if (!((sendMax && amount == null) || typeof amount === 'number' || typeof amount === 'string')) {
        return cb(new ClientError('Invalid amount'));
      }
    }

    const checkTxpAlreadyExists = (txProposalId, cb) => {
      if (!txProposalId) return cb();
      this.storage.fetchTx(this.walletId, txProposalId, cb);
    };

    this._runLocked(
      cb,
      cb => {
        let changeAddress, feePerKb, gasPrice, gasLimit, fee, maxGasFee, priorityGasFee;
        this.getWallet({}, (err, wallet: Wallet) => {
          if (err) return cb(err);
          if (!wallet.isComplete()) return cb(Errors.WALLET_NOT_COMPLETE);

          if (wallet.scanStatus == 'error') return cb(Errors.WALLET_NEED_SCAN);

          if (config.suspendedChains && config.suspendedChains.includes(wallet.chain)) {
            const Err = Errors.NETWORK_SUSPENDED;
            Err.message = Err.message.replace('$network', wallet.chain.toUpperCase());
            return cb(Err);
          }

          checkTxpAlreadyExists(opts.txProposalId, (err, txp) => {
            if (err) return cb(err);
            if (txp) return cb(null, txp);

            async.series(
              [
                next => {
                  if (ChainService.isUTXOChain(wallet.chain)) return next();
                  this.getAddresses({ reverse: true, limit: 1, noChange: true }, (err, mainAddr) => {
                    if (err) return next(err);
                    opts.from = mainAddr[0].address;
                    next();
                  });
                },
                next => {
                  this._validateAndSanitizeTxOpts(wallet, opts, next);
                },
                async next => {
                  try {
                    // throws if chain isn't SOL
                    await ChainService.validateCreateAta(wallet, opts);
                  } catch (error) {
                    return next(error);
                  }
                  return next();
                },
                next => {
                  this._canCreateTx((err, canCreate) => {
                    if (err) return next(err);
                    if (!canCreate) return next(Errors.TX_CANNOT_CREATE);
                    next();
                  });
                },
                async next => {
                  if (opts.sendMax) return next();
                  try {
                    changeAddress = await ChainService.getChangeAddress(this, wallet, opts);
                  } catch (error) {
                    return next(error);
                  }
                  return next();
                },
                async next => {
                  logger.info('Calculating fee for new tx: %o', {
                    from: opts.from, fee: opts.fee, input: opts.inputs?.length, gasLimit: opts.gasLimit, gasLimitBuffer: opts.gasLimitBuffer
                  });
                  if (!isNaN(opts.fee) && (opts.inputs || []).length > 0) return next();
                  try {
                    ({ feePerKb, gasPrice, maxGasFee, priorityGasFee, gasLimit, fee } = await ChainService.getFee(this, wallet, opts));
                    logger.info('ChainService.getFee return value %o', {
                      from: opts.from, feePerKb, gasPrice, maxGasFee, priorityGasFee, gasLimit, fee
                    });
                  } catch (error) {
                    return next(error);
                  }
                  next();
                },
                async next => {
                  // SOL is skipped since its a non necessary field that is expected to be provided by the client.
                  if (!opts.nonce && !Constants.SVM_CHAINS[wallet.chain.toUpperCase()] && !opts.deferNonce) {
                    try {
                      opts.nonce = await ChainService.getTransactionCount(this, wallet, opts.from);
                    } catch (error) {
                      return next(error);
                    }
                  }
                  return next();
                },
                async next => {
                  if (Constants.SVM_CHAINS[wallet.chain.toUpperCase()] && !opts.nonceAddress) { 
                    this._getBlockchainHeight(wallet.chain, wallet.network, (err, height, hash) => {
                      if (err) return next(err);
                      opts.blockHeight = height;
                      opts.blockHash = hash;
                      opts.refreshOnPublish = true;
                      return next();
                    });
                  } else {
                    return next();
                  }
                },
                async next => {
                  opts.signingMethod = opts.signingMethod || 'ecdsa';
                  opts.coin = opts.coin || wallet.coin;

                  if (!['ecdsa', 'schnorr'].includes(opts.signingMethod)) {
                    return next(Errors.WRONG_SIGNING_METHOD);
                  }

                  //  schnorr only on BCH
                  if (opts.coin != 'bch' && opts.signingMethod == 'schnorr') return next(Errors.WRONG_SIGNING_METHOD);

                  return next();
                },
                next => {
                  try {
                    let txOptsFee = fee;

                    if (!txOptsFee) {
                      const useInputFee = opts.inputs && isNaN(opts.feePerKb);
                      const isNotUtxoCoin = !ChainService.isUTXOChain(wallet.chain);
                      const shouldUseOptsFee = useInputFee || isNotUtxoCoin;

                      if (shouldUseOptsFee) {
                        txOptsFee = opts.fee;
                      }
                    }

                    const txOpts = {
                      id: opts.txProposalId,
                      walletId: this.walletId,
                      creatorId: this.copayerId,
                      coin: opts.coin,
                      chain: opts.chain?.toLowerCase() || Utils.getChain(opts.coin), // getChain -> backwards compatibility
                      network: wallet.network,
                      outputs: opts.outputs,
                      message: opts.message,
                      from: opts.from,
                      sendMax: opts.sendMax,
                      changeAddress,
                      feeLevel: opts.feeLevel,
                      feePerKb,
                      payProUrl: opts.payProUrl,
                      walletM: wallet.m,
                      walletN: wallet.n,
                      excludeUnconfirmedUtxos: !!opts.excludeUnconfirmedUtxos,
                      instantAcceptanceEscrow: opts.instantAcceptanceEscrow,
                      addressType: wallet.addressType,
                      customData: opts.customData,
                      inputs: opts.inputs,
                      version: opts.txpVersion,
                      fee: txOptsFee,
                      noShuffleOutputs: opts.noShuffleOutputs,
                      gasPrice,
                      maxGasFee,
                      priorityGasFee,
                      txType: opts.txType,
                      nonce: opts.nonce,
                      gasLimit, // For Multisend and Backward compatibility for BWC < v7.1.1
                      data: opts.data, // Backward compatibility for BWC < v7.1.1
                      tokenAddress: opts.tokenAddress,
                      multisigContractAddress: opts.multisigContractAddress,
                      multiSendContractAddress: opts.multiSendContractAddress,
                      destinationTag: opts.destinationTag,
                      invoiceID: opts.invoiceID,
                      signingMethod: opts.signingMethod,
                      isTokenSwap: opts.isTokenSwap,
                      enableRBF: opts.enableRBF,
                      replaceTxByFee: opts.replaceTxByFee,
                      multiTx: opts.multiTx,
                      blockHash: opts.blockHash,
                      blockHeight: opts.blockHeight,
                      nonceAddress: opts.nonceAddress,
                      category: opts.category,
                      fromKeyPair: opts.fromKeyPair,
                      priorityFee: opts.priorityFee,
                      computeUnits: opts.computeUnits,
                      memo: opts.memo,
                      fromAta: opts.fromAta,
                      decimals: opts.decimals,
                      refreshOnPublish: opts.refreshOnPublish,
                      deferNonce: opts.deferNonce,
                      flags: opts.flags
                    };
                    txp = TxProposal.create(txOpts);
                    next();
                  } catch (e) {
                    logger.error('Error creating TX: %o', e.stack || e.message || e);
                    return next(e);
                  }
                },
                async next => {
                  if (opts.chain != 'xrp') return next();
                  this.getBalance({ chain: opts.chain, wallet }, async (err, bal) => {
                    if (err) return next(err);
                    ChainService.getReserve(this, wallet, (err, reserve: number) => {
                      if (err) return next(err);
                      if (reserve > bal.totalConfirmedAmount - txp.getTotalAmount() - txp.fee) return next(Errors.BALANCE_BELOW_RESERVE);
                      return next();
                    });
                  });
                },
                next => {
                  return ChainService.selectTxInputs(this, txp, wallet, opts, next);
                },
                async next => {
                  if (!wallet.isZceCompatible() || !opts.instantAcceptanceEscrow) return next();
                  try {
                    opts.inputs = txp.inputs;
                    const escrowAddress = await ChainService.getChangeAddress(this, wallet, opts);
                    txp.escrowAddress = escrowAddress;
                  } catch (error) {
                    return next(error);
                  }
                  if (opts.dryRun) return next();
                  this._store(wallet, txp.escrowAddress, next, true);
                },
                next => {
                  if (!txp.multiSendContractAddress || !txp.tokenAddress) {
                    return next();
                  }
                  // Check that the multisend contract is approved in the token contract for the total amount
                  const bc = this._getBlockchainExplorer(wallet.chain, wallet.network);
                  if (!bc) return cb(new Error('Could not get blockchain explorer instance'));
                  bc.getTokenAllowance({
                    tokenAddress: txp.tokenAddress,
                    ownerAddress: txp.from,
                    spenderAddress: txp.multiSendContractAddress
                  }, (err, allowance) => {
                    if (err) { return next(err); }
                    if (BigInt(allowance) < txp.getTotalAmountBigInt()) {
                      return next(new Error(`Insufficient token allowance. Allowed: ${BigInt(allowance)}, Want: ${txp.getTotalAmountBigInt()}`));
                    }
                    return next();
                  });
                },
                next => {
                  if (!changeAddress || wallet.singleAddress || opts.dryRun || opts.changeAddress) return next();

                  this._store(wallet, txp.changeAddress, next, true);
                },
                next => {
                  if (opts.dryRun) return next();

                  if (txp.coin == 'bch' && txp.changeAddress) {
                    const format = opts.noCashAddr ? 'copay' : 'cashaddr';
                    txp.changeAddress.address = BCHAddressTranslator.translate(txp.changeAddress.address, format);
                  }

                  this.storage.storeTx(wallet.id, txp, next);
                }
              ],
              err => {
                if (err) return cb(err);

                if (txp.coin == 'bch') {
                  if (opts.returnOrigAddrOutputs) {
                    logger.info('Returning Orig BCH address outputs for compat');
                    txp.outputs = opts.origAddrOutputs;
                  }
                }
                return cb(null, txp);
              }
            );
          });
        });
      },
      10 * 1000
    );
  }


  publishTx(opts, cb) {
    this._publishTx(opts, (err, txp) => {
      if (err) return cb(err);
      if (opts.numberFormat) {
        txp = TxProposal.formatNumbers(txp, opts.numberFormat);
      }
      return cb(null, txp);
    });
  }

  /**
   * Publish an already created tx proposal so inputs are locked and other copayers in the wallet can see it.
   * @param {Object} opts
   * @param {string} opts.txProposalId - The tx id.
   * @param {string} opts.proposalSignature - S(raw tx). Used by other copayers to verify the proposal.
   * @param {Boolean} [opts.noCashAddr] - do not use cashaddress for bch
   */
  private _publishTx(opts, cb) {
    if (!checkRequired(opts, ['txProposalId', 'proposalSignature'], cb)) return;

    this._runLocked(cb, cb => {
      this.getWallet({}, (err, wallet: Wallet) => {
        if (err) return cb(err);

        if (config.suspendedChains && config.suspendedChains.includes(wallet.chain)) {
          const Err = Errors.NETWORK_SUSPENDED;
          Err.message = Err.message.replace('$network', wallet.chain.toUpperCase());
          return cb(Err);
        }

        this.storage.fetchTx(this.walletId, opts.txProposalId, (err, txp) => {
          if (err) return cb(err);
          if (!txp) return cb(Errors.TX_NOT_FOUND);
          if (!txp.isTemporary() && !txp.hasMutableTxData()) return cb(null, txp);
          // Broadcasted proposals should not be published again. Only temporary or pending proposals can be published.
          if (txp.isBroadcasted()) return cb(Errors.TX_ALREADY_BROADCASTED);
          if (!txp.isTemporary() && txp.status !== 'pending') return cb(Errors.TX_NOT_PENDING);

          const copayer = wallet.getCopayer(this.copayerId)!;

          let raw;
          try {
            raw = txp.getRawTx();
          } catch (ex) {
            return cb(ex);
          }

          let signingKey = this._getSigningKey(raw, opts.proposalSignature, copayer.requestPubKeys);
          if (!signingKey) {
            // The signature didn't match the current (refreshed) raw tx. Fall back to the previously-published
            // raw tx -- but only if it is bound to THIS proposal (differs from the current tx solely in the
            // field BWS mutates at publish: blockhash/nonce). Without that check a tampered stored proposal
            // could reuse an old, still-valid proposalSignature over prePublishRaw. Mirrors the client
            // Verifier.checkPrePublishRaw guard.
            if (txp.hasMutableTxData() && txp.prePublishRaw && ChainService.isPrePublishRawBound(txp)) {
              raw = txp.prePublishRaw;
              signingKey = this._getSigningKey(raw, opts.proposalSignature, copayer.requestPubKeys);
            }
          }
          if (!signingKey) {
            return cb(new ClientError('Invalid proposal signature'));
          }

          // Save signature info for other copayers to check
          if (!txp.proposalSignature) { // May already be set if republishing
            txp.proposalSignature = opts.proposalSignature;
            if (signingKey.selfSigned) {
              txp.proposalSignaturePubKey = signingKey.key;
              txp.proposalSignaturePubKeySig = signingKey.signature;
            }
          }

          ChainService.checkTxUTXOs(this, txp, opts, err => {
            if (err) return cb(err);
            txp.status = 'pending';
            ChainService.refreshTxData(this, txp, opts, (err, txp) => {
              if (err) return cb(err);
              if (txp.hasMutableTxData() && !txp.prePublishRaw) {
                // We save the original raw transaction for verification on republish
                txp.prePublishRaw = raw;
              }
              this.storage.storeTx(this.walletId, txp, err => {
                if (err) return cb(err);
                const action = txp.isRepublishEnabled() && txp.prePublishRaw ? 'UpdatedTxProposal' : 'NewTxProposal';
                this._notifyTxProposalAction(action, txp, () => {
                  if (txp.coin == 'bch' && txp.changeAddress) {
                    const format = opts.noCashAddr ? 'copay' : 'cashaddr';
                    txp.changeAddress.address = BCHAddressTranslator.translate(txp.changeAddress.address, format);
                  }
                  return cb(null, txp);
                });
              });
            });
          });
        });
      });
    });
  }

  /**
   * Retrieves a tx from storage.
   * @param {Object} opts
   * @param {string} opts.txProposalId - The tx proposal id.
   * @returns {Object} txProposal
   */
  getTx(opts, cb: (err: any, txp?: TxProposal) => void) {
    // the tx and its note are both completed from the wallet, so read it once
    this.storage.fetchWallet(this.walletId, (err, wallet) => {
      if (err) return cb(err);
      this.storage.fetchTx(this.walletId, opts.txProposalId, (err, txp) => {
        if (err) return cb(err);
        if (!txp) return cb(Errors.TX_NOT_FOUND);

        if (!txp.txid) return cb(null, txp);

        this.storage.fetchTxNote(this.walletId, txp.txid, (err, note) => {
          if (err) {
            this.logw(`Error fetching tx note for ${txp.txid}:`, err);
          }
          txp.note = note;
          return cb(null, txp);
        }, wallet);
      }, wallet);
    });
  }

  /**
   * Retrieves a tx from storage using txid
   * @param {Object} opts
   * @param {string} opts.txid - The tx blockchain id.
   * @returns {Object} txProposal
   */
  getTxByHash(opts, cb) {
    if (!checkRequired(opts, 'txid', cb)) return;

    // Scoped to this.walletId: the global storage.fetchTxByHash
    // would return any wallet's TxProposal for a known txid, disclosing a
    // foreign wallet's proposal data to any authenticated copayer. The
    // internal global consumers (BlockchainMonitor, getWalletFromIdentifier)
    // are unaffected; they keep calling storage.fetchTxByHash directly.
    this.storage.fetchWallet(this.walletId, (err, wallet) => {
      if (err) return cb(err);
      this.storage.fetchTxByHashForWallet(this.walletId, opts.txid, (err, txp) => {
        if (err) return cb(err);
        if (!txp) return cb(Errors.TX_NOT_FOUND);

        if (!txp.txid) return cb(null, txp);

        this.storage.fetchTxNote(this.walletId, txp.txid, (err, note) => {
          if (err) {
            this.logw(`Error fetching tx note for ${txp.txid}:`, err);
          }
          txp.note = note;
          return cb(null, txp);
        }, wallet);
      }, wallet);
    });
  }

  /**
   * Edit note associated to a txid.
   * @param {Object} opts
   * @param {string} opts.txid - The txid of the tx on the blockchain.
   * @param {string} opts.body - The contents of the note.
   */
  editTxNote(opts, cb) {
    if (!checkRequired(opts, 'txid', cb)) return;

    this._runLocked(cb, cb => {
      this.storage.fetchTxNote(this.walletId, opts.txid, (err, note) => {
        if (err) return cb(err);

        if (!note) {
          note = TxNote.create({
            walletId: this.walletId,
            txid: opts.txid,
            copayerId: this.copayerId,
            body: opts.body
          });
        } else {
          note.edit(opts.body, this.copayerId);
        }
        this.storage.storeTxNote(note, err => {
          if (err) return cb(err);
          this.storage.fetchTxNote(this.walletId, opts.txid, cb);
        });
      });
    });
  }

  /**
   * Get tx notes.
   * @param {Object} opts
   * @param {string} opts.txid - The txid associated with the note.
   */
  getTxNote(opts, cb) {
    if (!checkRequired(opts, 'txid', cb)) return;
    this.storage.fetchTxNote(this.walletId, opts.txid, cb);
  }

  /**
   * Get tx notes.
   * @param {Object} opts
   * @param {string} opts.minTs[=0] - The start date used to filter notes.
   */
  getTxNotes(opts, cb) {
    opts = opts || {};
    this.storage.fetchTxNotes(this.walletId, opts, cb);
  }

  /**
   * removeWallet
   *
   * @param opts
   * @param cb
   * @return {undefined}
   */
  removeWallet(opts, cb) {
    this._runLocked(cb, cb => {
      this.storage.removeWallet(this.walletId, cb);
    });
  }

  getRemainingDeleteLockTime(txp) {
    const now = Math.floor(Date.now() / 1000);

    const lockTimeRemaining = txp.createdOn + Defaults.DELETE_LOCKTIME - now;
    if (lockTimeRemaining < 0) return 0;

    // not the creator? need to wait
    if (txp.creatorId !== this.copayerId) return lockTimeRemaining;

    // has other approvers? need to wait
    const approvers = txp.getApprovers();
    if (approvers.length > 1 || (approvers.length == 1 && approvers[0] !== this.copayerId)) return lockTimeRemaining;

    return 0;
  }

  /**
   * removePendingTx
   *
   * @param opts
   * @param {string} opts.txProposalId - The tx id.
   * @return {undefined}
   */
  removePendingTx(opts, cb) {
    if (!checkRequired(opts, ['txProposalId'], cb)) return;

    this._runLocked(cb, cb => {
      this.getTx(
        {
          txProposalId: opts.txProposalId
        },
        (err, txp: TxProposal) => {
          if (err) return cb(err);

          if (!txp.isPending()) return cb(Errors.TX_NOT_PENDING);

          const deleteLockTime = this.getRemainingDeleteLockTime(txp);
          if (deleteLockTime > 0) return cb(Errors.TX_CANNOT_REMOVE);

          this.storage.removeTx(this.walletId, txp.id, async err => {
            if (err) return cb(err);
            try {
              const items = !txp.chain || ChainService.isUTXOChain(txp.chain) ? txp.inputPaths : txp.outputs;
              const sessionCount = Array.isArray(items) && items.length ? items.length : 1;
              await Promise.all(Array.from({ length: sessionCount }, (_, i) =>
                this.storage.removeTssSigSession({ id: `${txp.id}:input${i}` })
              ));
            } catch (err) {
              logger.warn('Error removing tss sig session for wallet %s txp %s: %o', this.walletId, txp.id, err);
            }
            this._notifyTxProposalAction('TxProposalRemoved', txp, cb);
          });
        }
      );
    });
  }

  _broadcastRawTx(chain, network, raw, cb) {
    const bc = this._getBlockchainExplorer(chain, network);
    if (!bc) return cb(new Error('Could not get blockchain explorer instance'));
    bc.broadcast(raw, (err, txid) => {
      if (err) {
        this.logw('Error broadcasting tx: %o %o %o %o', chain, network, raw, err);
        return cb(err);
      }
      return cb(null, txid);
    });
  }

  /**
   * Broadcast a raw transaction.
   * @param {Object} opts
   * @param {string} [opts.coin = 'btc'] - The coin for this transaction.
   * @param {string} [opts.chain = 'btc'] - The coin for this transaction.
   * @param {string} [opts.network = 'livenet'] - The Bitcoin network for this transaction.
   * @param {string} opts.rawTx - Raw tx data.
   */
  broadcastRawTx(opts, cb) {
    if (!checkRequired(opts, ['network', 'rawTx'], cb)) return;

    opts.chain = opts.chain || opts.coin || Defaults.COIN;
    if (!Utils.checkValueInCollection(opts.chain, Constants.CHAINS)) return cb(new ClientError('Invalid chain'));

    opts.network = Utils.getNetworkName(opts.chain, opts.network) || 'livenet';
    if (!Utils.checkValueInCollection(opts.network, Constants.NETWORKS[opts.chain])) return cb(new ClientError('Invalid network'));
    this._broadcastRawTx(opts.chain, opts.network, opts.rawTx, cb);
  }

  _checkTxInBlockchain(txp, cb) {
    if (!txp.txid) return cb();
    const bc = this._getBlockchainExplorer(txp.chain, txp.network);
    if (!bc) return cb(new Error('Could not get blockchain explorer instance'));
    bc.getTransaction(txp.txid, (err, tx) => {
      if (err) return cb(err);
      return cb(null, !!tx);
    });
  }

  /**
   * Sign a transaction proposal.
   * @param {Object} opts
   * @param {string} opts.txProposalId - The identifier of the transaction.
   * @param {string} opts.signatures - The signatures of the inputs of this tx for this copayer (in appearance order)
   * @param {string} opts.maxTxpVersion - Client's maximum supported txp version
   * @param {boolean} opts.supportBchSchnorr - indication whether to use schnorr for signing tx
   * @param {string} opts.numberFormat - Optional. If specified, the tx proposal will ensure the numbers are in the format specified (e.g. 'string'). This is to ensure precision handling matches the client's
   */
  signTx(opts, cb) {
    if (!checkRequired(opts, ['txProposalId', 'signatures'], cb)) return;
    opts.maxTxpVersion = opts.maxTxpVersion || 3;

    this.getWallet({}, (err, wallet: Wallet) => {
      if (err) return cb(err);

      if (config.suspendedChains && config.suspendedChains.includes(wallet.chain)) {
        const Err = Errors.NETWORK_SUSPENDED;
        Err.message = Err.message.replace('$network', wallet.chain.toUpperCase());
        return cb(Err);
      }

      this.getTx(
        {
          txProposalId: opts.txProposalId
        },
        async (err, txp: TxProposal) => {
          if (err) return cb(err);

          if (this._upgradeNeeded(UPGRADES.version_$gt_maxTxpVersion, { maxTxpVersion: opts.maxTxpVersion, version: txp.version })) {
            return cb(Errors.UPGRADE_NEEDED.withMessage('Your client does not support signing this transaction. Please upgrade'));
          }

          const action = txp.actions.find(a => a.copayerId === this.copayerId);
          if (action) return cb(Errors.COPAYER_VOTED);
          if (!txp.isPending()) return cb(Errors.TX_NOT_PENDING);

          // Client-supplied nonce override
          if (opts.nonce != null && [...Object.keys(Constants.EVM_CHAINS), 'XRP'].includes(wallet.chain.toUpperCase())) {
            txp.nonce = Number(opts.nonce);
          }

          if (this._upgradeNeeded(UPGRADES.BCH_schnorr, { signingMethod: txp.signingMethod, supportBchSchnorr: opts.supportBchSchnorr })) {
            return cb(Errors.UPGRADE_NEEDED);
          }

          if ([...Object.keys(Constants.EVM_CHAINS), 'XRP'].includes(wallet.chain.toUpperCase())) {
            try {
              const txps = await this.getPendingTxsPromise({});
              for (const t of txps) {
                if (t.id !== txp.id && t.nonce != null && txp.nonce != null && t.nonce <= txp.nonce && t.status !== 'rejected') {
                  return cb(Errors.TX_NONCE_CONFLICT);
                }
              }
              // A deferred txp matching a broadcasted txp's nonce means its JIT-assigned
              // value went stale. Non-deferred txps may reuse an in-flight nonce
              // intentionally (e.g. speed-up).
              if (txp.nonce != null && txp.deferNonce) {
                const broadcastedTxps = await util.promisify(this.storage.fetchBroadcastedTxs).call(this.storage, this.walletId, {
                  minTs: Math.floor(Date.now() / 1000) - Defaults.BROADCASTED_NONCE_SCAN_WINDOW
                });
                for (const t of broadcastedTxps || []) {
                  if (t.id !== txp.id && t.nonce != null && Number(t.nonce) === Number(txp.nonce)) {
                    return cb(Errors.TX_NONCE_CONFLICT);
                  }
                }
              }
            } catch (err) {
              return cb(err);
            }
          }
          

          const copayer = wallet.getCopayer(this.copayerId)!;
          const xPubKey = wallet.tssKeyId ? wallet.clientDerivedPublicKey : copayer.xPubKey;

          try {
            if (!txp.sign(this.copayerId, opts.signatures, xPubKey, opts.numberFormat)) {
              this.logw('Error signing transaction (BAD_SIGNATURES)');
              this.logw('Client version:', this.clientVersion);
              this.logw('Arguments:', JSON.stringify(opts));
              this.logw('Transaction proposal:', JSON.stringify(txp));
              const raw = ChainService.getBitcoreTx(txp).uncheckedSerialize();
              this.logw('Raw tx:', raw);
              return cb(Errors.BAD_SIGNATURES);
            }
          } catch (ex) {
            this.logw('Error signing transaction proposal:', ex);
            return cb(ex);
          }

          if (wallet.tssKeyId) {
            try {
              // Add the other copayers to the txp.copayers array
              //  so the client can see who participated in the signing.
              // Note we hardcode to input0 as that should always be present and should suffice for
              //  gathering copayers. However, there is a possibility that input1 (or any input >0)
              //  could contain a different set of copayers, depending on the client's implementation
              //  of TSS. While technically possible, it's unlikely and the impact is mostly aesthetic.
              const tssSigSeshId = `${txp.id}:input0`;
              const tssSigSession = await storage.fetchTssSigSession({ id: tssSigSeshId });
              if (!tssSigSession) {
                throw new Error('TSS signature session not found: ' + tssSigSeshId);
              }
              const copayerIds = tssSigSession.participants.map(p => p.copayerId);
              for (const copayerId of copayerIds) {
                if (copayerId === this.copayerId) continue;
                txp.addAction(copayerId, 'accept', null, opts.signatures, xPubKey);
              }
            } catch (err) {
              this.logw('Error finding accepting copayers for TSS txp: %o %o', txp.id, err);
            }
          }

          this.storage.storeTx(this.walletId, txp, err => {
            if (err) return cb(err);

            async.series(
              [
                next => {
                  this._notifyTxProposalAction(
                    'TxProposalAcceptedBy',
                    txp,
                    {
                      copayerId: this.copayerId
                    },
                    next
                  );
                },
                next => {
                  if (txp.isAccepted()) {
                    this._notifyTxProposalAction('TxProposalFinallyAccepted', txp, next);
                  } else {
                    next();
                  }
                }
              ],
              () => {
                return cb(null, txp);
              }
            );
          });
        }
      );
    });
  }

  prepareTx(opts, cb) {
    this._prepareTx(opts, (err, txp) => {
      if (err) return cb(err);
      if (opts.numberFormat) {
        txp = TxProposal.formatNumbers(txp, opts.numberFormat);
      }
      return cb(null, txp);
    });
  }  

  /**
   * Prepare a transaction proposal for signing.
   * Assigns JIT values (nonce, and in the future: fee, gas) to a deferred txp.
   * Called by the client just before signing.
   * @param {Object} opts
   * @param {string} opts.txProposalId - The identifier of the transaction.
   */
  private _prepareTx(opts, cb) {
    if (!checkRequired(opts, ['txProposalId'], cb)) return;

    this._runLocked(cb, cb => {
      this.getWallet({}, (err, wallet: Wallet) => {
        if (err) return cb(err);

        this.storage.fetchTx(this.walletId, opts.txProposalId, async (err, txp) => {
          if (err) return cb(err);
          if (!txp) return cb(Errors.TX_NOT_FOUND);
          if (!txp.isPending()) return cb(Errors.TX_NOT_PENDING);

          if (!txp.deferNonce) {
            // Not a deferred-nonce txp. Return it as-is
            return cb(null, txp);
          }

          if (!Constants.EVM_CHAINS[wallet.chain.toUpperCase()] && wallet.chain.toUpperCase() !== 'XRP') {
            return cb(null, txp);
          }

          try {
            // 1. Get confirmed nonce from blockchain
            const confirmedNonce = await ChainService.getTransactionCount(this, wallet, txp.from);

            // 2. Get pending TXP nonces from BWS's own database
            const pendingTxps = await this.getPendingTxsPromise({});
            const pendingNonces = pendingTxps
              .filter(t => t.id !== txp.id && t.nonce != null && t.status !== 'rejected')
              .map(t => Number(t.nonce));

            // 2b. Broadcasted-but-unmined txps still occupy their nonces but appear in
            // neither the confirmed count nor the pending set
            const broadcastedTxps = await util.promisify(this.storage.fetchBroadcastedTxs).call(this.storage, this.walletId, {
              minTs: Math.floor(Date.now() / 1000) - Defaults.BROADCASTED_NONCE_SCAN_WINDOW
            });
            const inFlightNonces = (broadcastedTxps || [])
              .filter(t => t.nonce != null && Number(t.nonce) >= Number(confirmedNonce))
              .map(t => Number(t.nonce));

            // 3. Calculate gap-free nonce
            let suggestedNonce = Number(confirmedNonce);
            const allNonces = [...pendingNonces, ...inFlightNonces].sort((a, b) => a - b);
            for (const n of allNonces) {
              if (n === suggestedNonce) {
                suggestedNonce++;
              }
            }

            txp.nonce = suggestedNonce;

            // 4. Store the updated txp
            this.storage.storeTx(this.walletId, txp, err => {
              if (err) return cb(err);
              return cb(null, txp);
            });
          } catch (err) {
            return cb(err);
          }
        });
      });
    });
  }

  _processBroadcast(txp, opts, cb) {
    $.checkState(txp.txid, 'Failed state: txp.txid undefined at <_processBroadcast()>');
    opts = opts || {};
    txp.setBroadcasted();
    this.storage.storeTx(this.walletId, txp, err => {
      if (err) return cb(err);

      const extraArgs = {
        txid: txp?.txids?.length ? txp.txids : txp.txid
      };
      if (opts.byThirdParty) {
        this._notifyTxProposalAction('NewOutgoingTxByThirdParty', txp, extraArgs);
      } else {
        this._notifyTxProposalAction('NewOutgoingTx', txp, extraArgs);
      }

      return cb(null, txp);
    });
  }

  /**
   * Broadcast a transaction proposal.
   * @param {Object} opts
   * @param {string} opts.txProposalId - The identifier of the transaction.
   */
  broadcastTx(opts, cb) {
    if (!checkRequired(opts, ['txProposalId'], cb)) return;

    this.getWallet({}, (err, wallet: Wallet) => {
      if (err) return cb(err);

      if (config.suspendedChains && config.suspendedChains.includes(wallet.chain)) {
        const Err = Errors.NETWORK_SUSPENDED;
        Err.message = Err.message.replace('$network', wallet.chain.toUpperCase());
        return cb(Err);
      }

      this.getTx({ txProposalId: opts.txProposalId }, (err, txp: TxProposal) => {
        if (err) return cb(err);

        if (txp.status == 'broadcasted') return cb(Errors.TX_ALREADY_BROADCASTED);
        if (txp.status != 'accepted') return cb(Errors.TX_NOT_ACCEPTED);

        const sub = TxConfirmationSub.create({
          copayerId: txp.creatorId,
          txid: txp.txid,
          walletId: txp.walletId,
          amount: txp.amount,
          isActive: true,
          isCreator: true
        });
        this.storage.storeTxConfirmationSub(sub, err => {
          if (err) logger.error('Could not store Tx confirmation subscription: %o', err);

          let raw;
          try {
            raw = txp.getRawTx();
          } catch (ex) {
            return cb(ex);
          }
          this._broadcastRawTx(wallet.chain, wallet.network, raw, (err, txid) => {
            if (err || txid != txp.txid) {
              const broadcastErr = err?.response ? this._cleanLogArgs(err)[0] : err?.stack || err?.message || err;
              this.logw('Broadcast failed: %o %o %o %o %o', wallet.id, wallet.chain, wallet.network, raw, broadcastErr);

              // Check if tx already in blockchain
              this._checkTxInBlockchain(txp, (err, isInBlockchain) => {
                if (err) return cb(err);
                if (!isInBlockchain) return cb(broadcastErr || 'broadcast error');

                this._processBroadcast(
                  txp,
                  {
                    byThirdParty: true
                  },
                  cb
                );
              });
            } else {
              this._processBroadcast(
                txp,
                {
                  byThirdParty: false
                },
                err => {
                  if (err) return cb(err);
                  return cb(null, txp);
                }
              );
            }
          });
        });
      });
    });
  }

  /**
   * Reject a transaction proposal.
   * @param {Object} opts
   * @param {string} opts.txProposalId - The identifier of the transaction.
   * @param {string} [opts.reason] - A message to other copayers explaining the rejection.
   */
  rejectTx(opts, cb) {
    if (!checkRequired(opts, ['txProposalId'], cb)) return;

    this.getTx(
      {
        txProposalId: opts.txProposalId
      },
      (err, txp: TxProposal) => {
        if (err) return cb(err);

        const action = txp.actions.find(a => a.copayerId === this.copayerId);

        if (action) return cb(Errors.COPAYER_VOTED);
        if (txp.status != 'pending') return cb(Errors.TX_NOT_PENDING);

        txp.reject(this.copayerId, opts.reason);

        this.storage.storeTx(this.walletId, txp, err => {
          if (err) return cb(err);

          async.series(
            [
              next => {
                this._notifyTxProposalAction(
                  'TxProposalRejectedBy',
                  txp,
                  {
                    copayerId: this.copayerId
                  },
                  next
                );
              },
              next => {
                if (txp.status == 'rejected') {
                  const rejectedBy = txp.actions.filter(a => a.type === 'reject').map(a => a.copayerId);

                  this._notifyTxProposalAction(
                    'TxProposalFinallyRejected',
                    txp,
                    {
                      rejectedBy
                    },
                    next
                  );
                } else {
                  next();
                }
              }
            ],
            () => {
              return cb(null, txp);
            }
          );
        });
      }
    );
  }


  /**
   * Retrieves pending transaction proposals.
   * @param {'number'|'string'|'hex'|'bigint'} opts.numberFormat The format to return numbers in. Not ALL numbers - just certain ones that are needed for tx building/verifying by the client.
   * @param cb
   */
  async getPendingTxs(opts, cb) {
    this._getPendingTxs(opts, (err, txps: ITxProposal[]) => {
      if (err) return cb(err);
      if (opts.numberFormat) {
        const formattedTxps = txps.map(t => TxProposal.formatNumbers(t, opts.numberFormat));
        return cb(null, formattedTxps);
      }
      return cb(null, txps);
    });
  }

  /**
   * Retrieves pending transaction proposals.
   * @param {Object} opts
   * @param {Boolean} opts.noCashAddr (do not use cashaddr, only for backwards compat)
   * @param {String} opts.tokenAddress ERC20 Token Contract Address
   * @param {String} opts.multisigContractAddress MULTISIG ETH Contract Address
   * @param {String} opts.network The network of the MULTISIG ETH transactions
   * @param {String} opts.numberFormat Return numbers as format. 'number' (default), 'hex', or 'string'
   * @returns {TxProposal[]} Transaction proposal.
   */
  private async _getPendingTxs(opts, cb: (err: any, txps?: ITxProposal[]) => void) {
    if (opts.multisigContractAddress) {
      try {
        const multisigTxpsInfo = await this.getMultisigTxpsInfo(opts);
        const txps = await this.storage.fetchEthPendingTxs(multisigTxpsInfo);
        return cb(null, txps);
      } catch (error) {
        return cb(error);
      }
    } else {
      this.storage.fetchPendingTxs(this.walletId, (err, txps) => {
        if (err) return cb(err);
        if (opts.tokenAddress) {
          txps = txps.filter(txp => opts.tokenAddress?.toLowerCase() === txp.tokenAddress?.toLowerCase());
        }
        for (const txp of txps) {
          txp.deleteLockTime = this.getRemainingDeleteLockTime(txp);
        };
        async.each(
          txps,
          (txp: ITxProposal, next) => {
            if (txp.status != 'accepted') return next();

            this._checkTxInBlockchain(txp, (err, isInBlockchain) => {
              if (err || !isInBlockchain) return next(err);
              this._processBroadcast(
                txp,
                {
                  byThirdParty: true
                },
                next
              );
            });
          },
          err => {
            txps = txps.filter(txp => txp.status !== 'broadcasted');

            if (txps[0] && txps[0].chain == 'bch') {
              const format = opts.noCashAddr ? 'copay' : 'cashaddr';
              for (const t of txps) {
                if (t.changeAddress) {
                  t.changeAddress.address = BCHAddressTranslator.translate(t.changeAddress.address, format);
                }
                for (const o of t.outputs) {
                  if (o.toAddress) {
                    o.toAddress = BCHAddressTranslator.translate(o.toAddress, format);
                  }
                }
              }
            }
            return cb(err, txps);
          }
        );
      }, opts.wallet);
    }
  }

  getPendingTxsPromise(opts): Promise<any> {
    return new Promise((resolve, reject) => {
      this.getPendingTxs(opts, (err, txps) => {
        if (err) return reject(err);
        return resolve(txps);
      });
    });
  }

  /**
   * Retrieves all transaction proposals in the range (maxTs-minTs)
   * Times are in UNIX EPOCH
   *
   * @param {Object} opts.minTs (defaults to 0)
   * @param {Object} opts.maxTs (defaults to now)
   * @param {Object} opts.limit
   * @returns {TxProposal[]} Transaction proposals, newer first
   */
  getTxs(opts, cb) {
    this.storage.fetchTxs(this.walletId, opts, (err, txps) => {
      if (err) return cb(err);
      return cb(null, txps);
    });
  }

  /**
   * Retrieves notifications after a specific id or from a given ts (whichever is more recent).
   *
   * @param {Object} opts
   * @param {Object} opts.notificationId (optional)
   * @param {Object} opts.minTs (optional) - default 0.
   * @returns {Notification[]} Notifications
   */
  getNotifications(opts, cb) {
    opts = opts || {};

    this.getWallet({}, (err, wallet: Wallet) => {
      if (err) return cb(err);

      async.map(
        [`${wallet.chain}:${wallet.network}`, this.walletId],
        (walletId, next) => {
          this.storage.fetchNotifications(walletId, opts.notificationId, opts.minTs || 0, next);
        },
        (err, res) => {
          if (err) return cb(err);

          const notifications = res!
            .flat()
            .map((n: INotification) => ({ ...n, walletId: this.walletId }))
            .sort((a, b) => a.id?.toString()?.localeCompare(b.id?.toString()));

          return cb(null, notifications);
        }
      );
    });
  }

  _normalizeTxHistory(walletId, txs: any[], dustThreshold, bcHeight, cb) {
    if (!txs?.length) return cb(null, txs);

    // console.log('[server.js.2915:txs:] IN NORMALIZE',txs); //TODO

    // One fee per TXID
    const indexedFee: any = _.keyBy(txs.filter(tx => tx.category === 'fee'), 'txid');
    const indexedSend = _.keyBy(txs.filter(tx => tx.category === 'send'), 'txid');
    const seenSend = {};
    const seenReceive = {};

    const moves: { [txid: string]: ITxProposal } = {};
    // remove 'fees' and 'moves' (probably change addresses)
    txs = txs.filter(tx => {
      // double spend or error
      // This should be shown on the client, so we dont remove it here
      //    if (tx.height && tx.height <= -3)
      //      return false;

      if (tx.category == 'receive') {
        if (tx.satoshis < dustThreshold) return false;

        const output = {
          address: tx.address,
          amount: Math.abs(tx.satoshis)
        };
        if (seenReceive[tx.txid]) {
          seenReceive[tx.txid].outputs.push(output);
          return false;
        } else {
          tx.outputs = [output];
          seenReceive[tx.txid] = tx;
          return true;
        }
      }
      if (tx.category == 'send') {
        const output = {
          address: tx.address,
          amount: Math.abs(tx.satoshis)
        };
        if (seenSend[tx.txid]) {
          seenSend[tx.txid].outputs.push(output);
          return false;
        } else {
          tx.outputs = [output];
          seenSend[tx.txid] = tx;
          return true;
        }
      }

      // move without send?
      if (tx.category == 'move' && !indexedSend[tx.txid]) {
        const output = {
          address: tx.address,
          amount: Math.abs(tx.satoshis)
        };

        if (moves[tx.txid]) {
          moves[tx.txid].outputs.push(output);
          return false;
        } else {
          moves[tx.txid] = tx;
          tx.outputs = [output];
          return true;
        }
      }
    });

    // Filter out moves:
    // This are moves from the wallet to itself. There are 2+ outputs. one if the change
    // the other a main address for the wallet.
    for (const txid in moves) {
      if (moves[txid].outputs.length <= 1) {
        delete moves[txid];
      }
    }

    const fixMoves = cb2 => {
      if (!Object.keys(moves).length) return cb2();

      // each detected duplicate output move
      const moves3 = Object.values(moves).flatMap(m => m.outputs);
      // check output address for change address
      this.storage.fetchAddressesByWalletId(walletId, moves3.map(m => m.address), (err, addrs) => {
        if (err) return cb(err);

        const isChangeAddress = _.countBy(addrs.filter(a => a.isChange), 'address');
        for (const x of Object.values(moves)) {
          x.outputs = x.outputs.filter(o => !isChangeAddress[o.address!]);
        }
        return cb2();
      });
    };

    fixMoves(err => {
      if (err) return cb(err);

      const ret = (txs || []).map(tx => {
        const t = new Date(tx.blockTime).getTime() / 1000;
        const c = tx.height >= 0 && bcHeight >= tx.height ? bcHeight - tx.height + 1 : 0;

        // This adapter rebuilds the abiType property from data contained in the effects so that it returns what wallet is used to
        // If we remove the slight reliance in the wallet on abiType then we can remove this adapter
        function recreateAbiType(effects) {
          // Check if any top level effects are ERC20 transfers
          if (effects && effects.length) {
            const erc20Transfer = effects.find(e => e.type == 'ERC20:transfer' && e.callStack == '');
            if (erc20Transfer) {
              // This is the only data used in old wallet and bitpay-app
              return { name: 'transfer' };
            }
          }
          return undefined;
        }

        const ret = {
          id: tx.id,
          txid: tx.txid,
          confirmations: c,
          blockheight: tx.height > 0 ? tx.height : null,
          fees: tx.fee ?? (indexedFee[tx.txid] ? Math.abs(indexedFee[tx.txid].satoshis) : null),
          time: t,
          size: tx.size,
          amount: 0,
          action: undefined as string | undefined,
          addressTo: undefined,
          outputs: undefined,
          dust: false,
          error: tx.error,
          internal: tx.internal,
          network: tx.network,
          chain: tx.chain,
          data: tx.data,
          abiType: tx.abiType || recreateAbiType(tx.effects),
          gasPrice: tx.gasPrice,
          maxGasFee: tx.maxGasFee,
          priorityGasFee: tx.priorityGasFee,
          txType: tx.txType,
          gasLimit: tx.gasLimit,
          receipt: tx.receipt ? { ...tx.receipt, logs: undefined } : undefined,
          nonce: tx.nonce,
          effects: tx.effects
        };
        switch (tx.category) {
          case 'send':
            ret.action = 'sent';
            ret.amount = Math.abs(tx.outputs.reduce((sum, o) => sum += o.amount, 0)) || Math.abs(tx.satoshis);
            ret.addressTo = tx.outputs ? tx.outputs[0].address : null;
            ret.outputs = tx.outputs;
            break;
          case 'receive':
            ret.action = 'received';
            ret.outputs = tx.outputs;
            ret.amount = Math.abs(tx.outputs.reduce((sum, o) => sum += o.amount, 0)) || Math.abs(tx.satoshis);
            ret.dust = ret.amount < dustThreshold;
            break;
          case 'move':
            ret.action = 'moved';
            ret.amount = Math.abs(tx.satoshis);
            ret.addressTo = tx.outputs && tx.outputs.length ? tx.outputs[0].address : null;
            ret.outputs = tx.outputs;
            break;
          default:
            ret.action = 'invalid';
        }

        // not available
        // inputs: inputs,
        return ret;

        // filter out dust
      }).filter(x => !x.dust);

      // console.log('[server.js.2965:ret:] END',ret); //TODO
      return cb(null, ret);
    });
  }

  _getBlockchainHeight(chain, network, cb) {
    const cacheKey = Storage.BCHEIGHT_KEY + ':' + chain + ':' + network;
    const cacheTime = Defaults.BLOCKHEIGHT_CACHE_TIME[chain.toLowerCase()] || Defaults.BLOCKHEIGHT_CACHE_TIME.default;

    this.storage.checkAndUseGlobalCache(cacheKey, cacheTime, (err, values) => {
      if (err) return cb(err);

      if (values) return cb(null, values.current, values.hash, true);

      values = {};

      const bc = this._getBlockchainExplorer(chain, network);
      if (!bc) return cb(new Error('Could not get blockchain explorer instance'));
      bc.getBlockchainHeight((err, height, hash) => {
        if (!err && height > 0) {
          values.current = height;
          values.hash = hash;
        } else {
          return cb(err || 'wrong height');
        }

        this.storage.storeGlobalCache(cacheKey, values, err => {
          if (err) {
            this.logw('Could not store bc height cache:', err);
          }
          return cb(null, values.current, values.hash);
        });
      });
    });
  }

  updateWalletV8Keys(wallet) {
    if (!wallet.beAuthPrivateKey2) {
      this.logd('Adding wallet beAuthKey');
      wallet.updateBEKeys();
    }
  }

  registerWalletV8(wallet: Wallet, cb) {
    if (wallet.beRegistered) {
      return cb();
    }
    const bc = this._getBlockchainExplorer(wallet.chain, wallet.network);

    if (!bc) return cb(new Error('Could not get blockchain explorer instance'));

    this.logd('Registering wallet');
    bc.register(wallet, err => {
      if (err) {
        return cb(err);
      }
      wallet.beRegistered = true;
      return this.storage.storeWalletRegistration(wallet, err => cb(err, true));
    });
  }

  /**
   * Checks whether the wallet's addresses are in sync with bitcore-node
   * @param {Object} bc
   * @param {Wallet} wallet
   * @param {Boolean} simpleRun Only compare the address count with the one last checked
   * @param {Function} cb
   * @param {Boolean} checkNow (optional) check even if the address count is unchanged or the last check or resync was recent
   */
  checkWalletSync(bc, wallet, simpleRun, cb, checkNow?) {
    if (!wallet.addressManager) return cb(null, true);

    // check cache
    const totalAddresses = wallet.addressManager.receiveAddressIndex + wallet.addressManager.changeAddressIndex;

    this.storage.getWalletAddressChecked(wallet.id, (err, checked) => {
      const isCountUnchanged = checked?.totalAddresses == totalAddresses;

      // only check total number of addreses
      if (!isCountUnchanged && simpleRun) return cb();

      this.storage.getWalletResyncPending(wallet.id).then(pending => {
        if (isCountUnchanged && !pending && !checkNow) {
          logger.debug('addresses checked already');
          return cb(null, true);
        }
        if (simpleRun) return cb();

        // The full check reads every address of the wallet, here and on bitcore-node, so it is not repeated until
        // nextCheckOn. True here means there is nothing to do now, not that the wallet is known to be in sync.
        // An unfinished resync has its own time: a check that was running when it started can still set nextCheckOn.
        if (!checkNow && (pending ? pending.retryOn : checked?.nextCheckOn) > Date.now()) {
          logger.debug('wallet checked recently');
          return cb(null, true);
        }

        // A resync that did not finish may have left addresses on bitcore-node without their coins. The sums can match
        // then, so resync again without comparing them.
        if (pending) return cb(null, false);

        this._compareAddresses(bc, wallet).then(isOK => cb(null, isOK), err => {
          this.logw('Could not check the wallet addresses, ignoring:', err);
          return cb(err);
        });
      }, cb);
    });
  }

  /**
   * Compares the sum of the wallet's addresses here with bitcore-node's.
   * Resolves to whether they match, and rejects when that could not be determined.
   */
  async _compareAddresses(bc, wallet): Promise<boolean> {
    const totalBefore = await this.storage.fetchWalletAddressCount(wallet.id);
    const unsyncedBefore = await this.storage.hasUnsyncedAddresses(wallet.id);
    const localCheck = await this.storage.walletCheck({ walletId: wallet.id }) as { sum: number };

    let serverCheck: { sum: number };
    try {
      serverCheck = await util.promisify(bc.getCheckData).call(bc, wallet) as { sum: number };
    } catch (err: any) {
      // bitcore-node lost the wallet's registration, so it needs a resync. The body is checked too because a server
      // that does not support walletCheck also returns a 404.
      if (err?.statusCode === 404 && err.error === 'Wallet not found') {
        this.logw('Wallet not found at bitcore WalletCheck');
        return false;
      }
      throw err;
    }
    if (serverCheck?.sum == null) throw new Error('No sum in the WalletCheck response');

    if (serverCheck.sum == localCheck.sum) {
      logger.debug('Wallet Sync Check OK');
      // Don't count an address that is not marked as sent: if sending it fails, it would not be sent again. Read after
      // the check, because a scan can clear the marks during it.
      if (await this.storage.hasUnsyncedAddresses(wallet.id)) {
        await this._setWalletNextCheck(wallet.id, Defaults.WALLET_SYNC_CHECK_INTERVAL);
        return true;
      }
      await util.promisify(this.storage.setWalletAddressChecked)
        .call(this.storage, wallet.id, totalBefore, Date.now() + Defaults.WALLET_SYNC_CHECK_INTERVAL);
      return true;
    }

    // An address is stored here before it is sent to bitcore-node, so one created while the two sums were read can be in
    // one sum and not the other. The mismatch then says nothing about the sync: don't act on it, and check again later.
    // Storing an address writes it, then the count, then marks it as sent: reading the count first above and last here
    // catches it at any of these steps.
    const unsyncedAfter = await this.storage.hasUnsyncedAddresses(wallet.id);
    const totalAfter = await this.storage.fetchWalletAddressCount(wallet.id);
    if (unsyncedBefore || unsyncedAfter || totalBefore !== totalAfter) {
      await this._setWalletNextCheck(wallet.id, Defaults.WALLET_SYNC_RETRY_INTERVAL);
      throw new Error('Addresses were added or not sent yet during the check');
    }

    logger.warn('ERROR: Wallet check failed: %o', { localCheck, serverCheck });
    return false;
  }

  _setWalletNextCheck(walletId: string, wait: number): Promise<void> {
    return util.promisify(this.storage.setWalletNextCheck).call(this.storage, walletId, Date.now() + wait) as Promise<void>;
  }

  /**
   * Syncs wallet regitration and address with a V8 type blockexplorerer
   * @param {Wallet} wallet
   * @param {Function} cb 
   * @param {Boolean} skipCheck (optional) skip verification step
   * @param {Number} count (optional) counter for recursive calls
   * @param {Boolean} force (optional) force a re-sync
   * @param {Boolean} checkNow (optional) check even if the address count is unchanged or the last check or resync was recent
   * @returns 
   */
  syncWallet(wallet, cb, skipCheck?, count?, force?, checkNow?) {
    count = count || 0;
    const bc = this._getBlockchainExplorer(wallet.chain, wallet.network);
    if (!bc) {
      return cb(new Error('Could not get blockchain explorer instance'));
    }

    this.updateWalletV8Keys(wallet);
    this.registerWalletV8(wallet, (err, justRegistered) => {
      if (err) {
        return cb(err);
      }

      // First
      this.checkWalletSync(bc, wallet, true, (err, isOK) => {
        // ignore err
        if (isOK && !justRegistered && !force) return cb();

        const fetchAddresses = (force ? this.storage.fetchAddressesToSync : this.storage.fetchUnsyncAddresses).bind(this.storage);
        fetchAddresses(wallet.id, (err, addresses) => {
          if (err) {
            return cb(err);
          }

          const syncAddr = (addresses, icb) => {
            if (!addresses?.length) {
              // this.logi('Addresses already sync');
              return icb();
            }

            const addressStr = addresses.map(x => {
              ChainService.addressFromStorageTransform(wallet.chain, wallet.network, x);
              return x.address;
            });

            this.logd('Syncing addresses: ', addressStr.length);
            bc.addAddresses(wallet, addressStr, err => {
              if (err) return cb(err);
              this.storage.markSyncedAddresses(addresses.map(x => x._id), icb);
            }, { reprocess: force });
          };

          syncAddr(addresses, () => {
            if (skipCheck || doNotCheckV8) return cb();

            this.checkWalletSync(bc, wallet, false, (err, isOK) => {
              // couldn't check, so there's no known mismatch to resync for
              if (err) return cb();

              if (isOK) return cb();

              if (count++ >= 1) {
                logger.warn('## ERROR: TRIED TO SYNC WALLET AND FAILED. GIVING UP');
                return this._setWalletNextCheck(wallet.id, Defaults.WALLET_SYNC_CHECK_INTERVAL).then(() => cb(), () => cb());
              }
              this._resyncWallet(bc, wallet, count, cb, checkNow);
            }, checkNow);
          });
        });
      }, checkNow);
    });
  }

  /**
   * Registers the wallet with bitcore-node again, sends it every address of the wallet, then syncs and checks again.
   * One resync at a time per wallet: other requests (on any server) that find the same mismatch meanwhile skip it.
   */
  _resyncWallet(bc, wallet, count, cb, checkNow?) {
    // Read before getting the lock: a resync that starts after this one got it, because this one lost it, changes the
    // mark, and this one then stops instead of replacing the newer mark. If the newer one already finished and removed
    // its mark, this one can go on, which only repeats the work.
    this.storage.getWalletResyncPending(wallet.id)
      .then(pending => this._resyncWalletLocked(bc, wallet, count, cb, pending, checkNow), cb);
  }

  _resyncWalletLocked(bc, wallet, count, cb, pending: IWalletResync | null, checkNow?) {
    const token = 'resync-' + wallet.id;
    const lockOpts = { waitTime: 0, lockTime: Defaults.WALLET_RESYNC_LOCK_TIME, keepAliveTime: Defaults.WALLET_RESYNC_MAX_TIME };
    this.lock.acquire(token, lockOpts, (err, release) => {
      if (err) {
        this.logw('Wallet resync skipped, could not get its lock:', err);
        return cb();
      }
      const done = (...args) => release!(() => cb(...args));

      const owner = uuidv4();
      this._sendAllAddresses(bc, wallet, count, owner, pending, checkNow).then(sent => {
        if (!sent) return done();
        // Then the usual sync: it sends what was stored meanwhile and checks the wallet again.
        this.syncWallet(wallet, done, false, count, false, checkNow);
      }, err => {
        this.storage.setWalletResyncRetry(wallet.id, owner, Date.now() + Defaults.WALLET_SYNC_RETRY_INTERVAL)
          .then(() => done(err), () => done(err));
      });
    });
  }

  /**
   * The resync itself. Resolves to false, without sending anything, if another request checked the wallet or tried a
   * resync since this one found the mismatch. With checkNow it only stops if the mark changed since then.
   * The owner tells this resync from one that starts if this one loses its lock.
   * Pending is the mark of an unfinished resync, as it was before this one got the lock.
   */
  async _sendAllAddresses(bc, wallet, count, owner: string, pending: IWalletResync | null, checkNow?): Promise<boolean> {
    const storage = this.storage;
    const checked = await util.promisify(storage.getWalletAddressChecked).call(storage, wallet.id) as { nextCheckOn?: number } | undefined;
    if (!checkNow && ((pending ? pending.retryOn : checked?.nextCheckOn) ?? 0) > Date.now()) {
      this.logi('Wallet resync skipped, another request checked or resynced the wallet meanwhile');
      return false;
    }

    // Before any step that can fail, so a resync that stops is always marked. Other requests don't try one before
    // retryOn. If this one takes longer, they try and only find its lock.
    if (!await storage.setWalletResyncPending(wallet.id, owner, Date.now() + Defaults.WALLET_RESYNC_LOCK_TIME, pending)) {
      this.logi('Wallet resync skipped, another request tried one meanwhile');
      return false;
    }

    logger.info('Trying to RESYNC wallet... count:' + count);
    wallet.beRegistered = false;
    await util.promisify(storage.clearWalletRegistration).call(storage, wallet.id);
    await util.promisify(this.registerWalletV8).call(this, wallet);

    const addresses = await util.promisify(storage.fetchAddresses).call(storage, wallet.id) as { address: string }[];
    const addressStr = addresses.map(x => {
      ChainService.addressFromStorageTransform(wallet.chain, wallet.network, x);
      return x.address;
    });
    this.logd('Resyncing addresses: ', addressStr.length);
    await new Promise<void>((resolve, reject) => {
      bc.addAddresses(wallet, addressStr, err => (err ? reject(err) : resolve()), { reprocess: false });
    });

    // Drops what was cached from bitcore-node during the resync, and lets the check after this one run
    await util.promisify(storage.clearWalletCache).call(storage, wallet.id);
    await storage.clearWalletResyncPending(wallet.id, owner);
    return true;
  }

  static _getResultTx(wallet, indexedAddresses, tx, opts) {
    let amountIn, amountOut, amountOutChange;
    let amount, action, addressTo;
    let inputs, outputs, foreignCrafted;

    const sum = (items, isMine, isChange = false) => {
      return items.filter(i => i.isMine == isMine && i.isChange == isChange).reduce((sum, i) => sum += i.amount, 0);
    };

    const classify = items => {
      return items.map(item => {
        const address = indexedAddresses[item.address];
        return {
          address: item.address,
          amount: item.amount,
          isMine: !!address,
          isChange: address ? address.isChange || wallet.singleAddress : false
        };
      });
    };

    if (tx.outputs.length || tx.inputs.length) {
      inputs = classify(tx.inputs);
      outputs = classify(tx.outputs);
      amountIn = sum(inputs, true);
      amountOut = sum(outputs, true, false);
      amountOutChange = sum(outputs, true, true);
      if (amountIn == amountOut + amountOutChange + (amountIn > 0 ? tx.fees : 0)) {
        amount = amountOut;
        action = 'moved';
      } else {
        // BWS standard sent
        // (amountIn > 0 && amountOutChange >0 && outputs.length <= 2)
        amount = amountIn - amountOut - amountOutChange - (amountIn > 0 && amountOutChange > 0 ? tx.fees : 0);
        action = amount > 0 ? 'sent' : 'received';
      }

      amount = Math.abs(amount);
      if (action === 'sent' || action === 'moved') {
        const firstExternalOutput = outputs.find(o => o.isMine === false);
        addressTo = firstExternalOutput ? firstExternalOutput.address : null;
      }

      if (action == 'sent' && inputs.length !== inputs.filter(i => i.isMine).length) {
        foreignCrafted = true;
      }
    } else {
      action = 'invalid';
      amount = 0;
    }

    const newTx = {
      txid: tx.txid,
      action,
      amount,
      fees: tx.fees,
      time: tx.time,
      addressTo,
      confirmations: tx.confirmations,
      foreignCrafted,
      outputs: undefined,
      feePerKb: undefined as number | undefined,
      inputs: undefined
    };

    if (Utils.isNumber(tx.size) && tx.size > 0) {
      newTx.feePerKb = +((tx.fees * 1000) / tx.size).toFixed();
    }

    if (opts.includeExtendedInfo) {
      newTx.inputs = inputs.map(input => {
        return _.pick(input, 'address', 'amount', 'isMine');
      });
      newTx.outputs = outputs.map(output => {
        return _.pick(output, 'address', 'amount', 'isMine');
      });
    } else {
      outputs = outputs.filter(o => !o.isChange);
      if (action == 'received') {
        outputs = outputs.filter(o => o.isMine);
      }
      newTx.outputs = outputs.map(o => ({
        amount: o.amount,
        address: o.address
      }));
    }

    return newTx;
  }

  static _addProposalInfo(tx: any, indexedProposals: { [txid: string]: TxProposal }, opts: any) {
    opts = opts || {};
    const proposal = indexedProposals[tx.txid];
    if (proposal) {
      tx.createdOn = proposal.createdOn;
      tx.proposalId = proposal.id;
      tx.proposalType = proposal.type;
      tx.creatorName = proposal.creatorName;
      tx.message = proposal.message;
      // proposal.txid is the hash of the last signed raw
      const signedRawCount = Array.isArray(proposal.raw) ? proposal.raw.length : 1;
      tx.nonce = signedRawCount > 1 ? Number(proposal.nonce ?? 0) + signedRawCount - 1 : proposal.nonce;
      tx.actions = proposal.actions.map(action => {
        return _.pick(action, ['createdOn', 'type', 'copayerId', 'copayerName', 'comment']);
      });
      for (const output of tx.outputs || []) {
        if (proposal.outputs) {
          const txpOut = proposal.outputs.find(o => o.toAddress === output.address && o.amount === output.amount);
          output.message = txpOut ? txpOut.message : null;
        }
      }
      tx.customData = proposal.customData;

      tx.createdOn = proposal.createdOn;
      if (opts.includeExtendedInfo) {
        tx.raw = proposal.raw;
      }
      // .sentTs = proposal.sentTs;
      // .merchant = proposal.merchant;
      // .paymentAckMemo = proposal.paymentAckMemo;
    }
  }

  static _addNotesInfo(tx, indexedNotes) {
    const note = indexedNotes[tx.txid];
    if (note) {
      tx.note = _.pick(note, ['body', 'editedBy', 'editedByName', 'editedOn']);
    }
  }

  /**
   * // Create Advertisement
   * @param opts
   * @param cb
   */
  createAdvert(opts, cb) {
    opts = opts ? _.clone(opts) : {};

    // Usually do error checking on preconditions
    if (!checkRequired(opts, ['title'], cb)) {
      return;
    }
    // Check if ad exists already

    const checkIfAdvertExistsAlready = (adId, cb) => {
      this.storage.fetchAdvert(opts.adId, (err, result) => {
        if (err) return cb(err);

        if (result) {
          return cb(Errors.AD_ALREADY_EXISTS);
        }

        if (!result) {
          const x = new Advertisement();

          x.advertisementId = opts.advertisementId || uuidv4();
          x.name = opts.name;
          x.title = opts.title;
          x.country = opts.country;
          x.type = opts.type;
          x.body = opts.body;
          x.imgUrl = opts.imgUrl;
          x.linkText = opts.linkText;
          x.linkUrl = opts.linkUrl;
          x.isAdActive = opts.isAdActive;
          x.dismissible = opts.dismissible;
          x.signature = opts.signature;
          x.app = opts.app;
          x.isTesting = opts.isTesting;

          return cb(null, x);
        }
      });
    };

    this._runLocked(
      cb,
      cb => {
        checkIfAdvertExistsAlready(opts.adId, (err, advert) => {
          if (err) throw err;
          if (advert) {
            this.storage.storeAdvert(advert, cb);
          }
        });
      },
      10 * 1000
    );
  }

  /**
   * Get All active (live) advertisements
   * @param opts
   * @param opts.adId - adId of advert to get
   * @param cb
   */
  getAdvert(opts, cb) {
    this.storage.fetchAdvert(opts.adId, (err, advert) => {
      if (err) return cb(err);
      return cb(null, advert);
    });
  }

  /**
   * Get All active (live) advertisements
   * @param opts
   * @param cb
   */
  getAdverts(opts, cb) {
    this.storage.fetchActiveAdverts((err, adverts) => {
      if (err) return cb(err);
      return cb(null, adverts);
    });
  }

  /**
   * Get adverts by country
   * @param opts.country
   * @param cb
   */
  getAdvertsByCountry(opts, cb) {
    this.storage.fetchAdvertsByCountry(opts.country, (err, adverts) => {
      if (err) return cb(err);
      return cb(null, adverts);
    });
  }

  /**
   * Get All active (live) advertisements
   * @param opts
   * @param cb
   */
  getTestingAdverts(opts, cb) {
    this.storage.fetchTestingAdverts((err, adverts) => {
      if (err) return cb(err);
      return cb(null, adverts);
    });
  }

  /**
   * Get all adverts regardless of inactive or active.
   * @param opts
   * @param cb
   */
  getAllAdverts(opts, cb) {
    this._runLocked(cb, cb => {
      this.getAllAdverts(opts, cb);
    });
  }

  removeAdvert(opts, cb) {
    opts = opts ? _.clone(opts) : {};

    // Usually do error checking on preconditions
    if (!checkRequired(opts, ['adId'], cb)) {
      throw new Error('adId is missing');
    }
    // Check if ad exists already

    const checkIfAdvertExistsAlready = (adId, cb) => {
      this.storage.fetchAdvert(opts.adId, (err, result) => {
        if (err) return cb(err);

        if (!result) {
          throw new Error('Advertisement does not exist: ' + opts.adId);
        }

        if (result) {
          this.logw('Advert already exists:', opts.adId);
          return cb(null, adId);
        }
      });
    };

    this._runLocked(
      cb,
      cb => {
        checkIfAdvertExistsAlready(opts.adId, (err, adId) => {
          if (err) throw err;
          this.storage.removeAdvert(adId, cb); // TODO: add to errordefinitions Errors.ADVERTISEMENT already exists
        });
      },
      10 * 1000
    );
  }

  activateAdvert(opts, cb) {
    opts = opts ? _.clone(opts) : {};
    // Usually do error checking on preconditions
    if (!checkRequired(opts, ['adId'], cb)) {
      throw new Error('adId is missing');
    }

    this.storage.activateAdvert(opts.adId, (err, result) => {
      if (err) return cb(err);
      return cb(null, result);
    });
  }

  deactivateAdvert(opts, cb) {
    opts = opts ? _.clone(opts) : {};
    // Usually do error checking on preconditions
    if (!checkRequired(opts, ['adId'], cb)) {
      throw new Error('adId is missing');
    }

    this.storage.deactivateAdvert(opts.adId, (err, result) => {
      if (err) return cb(err);
      return cb(null, result);
    });
  }

  tagLowFeeTxs(wallet: IWallet, txs: any[], cb) {
    const unconfirmed = txs.filter(tx => tx.confirmations === 0);
    if (!unconfirmed.length) return cb();

    this.getFeeLevels(
      {
        chain: wallet.chain,
        network: wallet.network
      },
      (err, levels) => {
        if (err) {
          this.logw('Could not fetch fee levels:', err);
        } else {
          const level = levels.find(l => l.level === 'superEconomy');
          if (!level || !level.nbBlocks) {
            this.logi('Cannot compute super economy fee level from blockchain');
          } else {
            const minFeePerKb = level.feePerKb;
            for (const tx of unconfirmed) {
              tx.lowFees = tx.feePerKb < minFeePerKb;
            }
          }
        }
        return cb();
      }
    );
  }

  getTxHistoryV8(bc: V8, wallet, opts, skip, limit, cb) {
    let bcHeight,
      bcHash,
      lastTxs,
      cacheStatus,
      resultTxs = [],
      fromCache = false;
    let txsToCache = [],
      fromBc;
    let streamData;
    let streamKey;

    let walletCacheKey = wallet.id;
    if (opts.tokenAddress) {
      wallet.tokenAddress = opts.tokenAddress;
      walletCacheKey = `${wallet.id}-${opts.tokenAddress}`;
    }

    if (opts.multisigContractAddress) {
      wallet.multisigContractAddress = opts.multisigContractAddress;
      walletCacheKey = `${wallet.id}-${opts.multisigContractAddress}`;
    }

    async.series(
      [
        next => {
          // be sure the wallet is onsync
          this.syncWallet(wallet, next, true);
        },
        next => {
          this._getBlockchainHeight(wallet.chain, wallet.network, (err, height, hash) => {
            if (err) return next(err);
            bcHeight = height;
            bcHash = hash;
            streamKey = (this.userAgent || '') + '-' + limit + '-' + bcHash;
            return next();
          });
        },
        next => {
          this.storage.getTxHistoryCacheStatusV8(walletCacheKey, (err, inCacheStatus) => {
            if (err) return cb(err);
            cacheStatus = inCacheStatus;
            return next();
          });
        },
        next => {
          if (skip == 0 || !streamKey) return next();

          logger.debug('Checking streamKey/skip %o', { streamKey, skip });
          this.storage.getTxHistoryStreamV8(walletCacheKey, (err, result) => {
            if (err) return next(err);
            if (!result) return next();

            if (result.streamKey != streamKey) {
              logger.debug('Deleting old stream cache:' + result.streamKey);
              return this.storage.clearTxHistoryStreamV8(walletCacheKey, next);
            }

            streamData = result.items;
            logger.debug(`Using stream cache: ${streamData.length} txs`);
            return next();
          });
        },
        next => {
          if (streamData) {
            lastTxs = streamData;
            if (cacheStatus.tipTxId) {
              // Stream data can outlive cache promotion, so trim any entries that
              // are now part of the durable cache before paging.
              lastTxs = _.takeWhile(lastTxs, (tx: any) => {
                return tx.txid != cacheStatus.tipTxId;
              });
            }
            return next();
          }

          const startBlock = cacheStatus.updatedHeight || 0;
          logger.debug(' ########### GET HISTORY v8 startBlock/bcH] %o', { startBlock, bcHeight });

          bc.getTransactions(wallet, startBlock, (err, txs) => {
            if (err) return cb(err);
            const dustThreshold = ChainService.getDustAmountValue(wallet.chain);
            this._normalizeTxHistory(walletCacheKey, txs, dustThreshold, bcHeight, (err, inTxs: any[]) => {
              if (err) return cb(err);

              if (cacheStatus.tipTxId) {
                // first item is the most recent tx.
                // removes already cache txs
                lastTxs = _.takeWhile(inTxs, tx => {
                  // cacheTxs are very confirmed, so can't be reorged
                  return tx.txid != cacheStatus.tipTxId;
                });

                // only store stream IF cache is been used.
                //
                logger.info(`Storing stream cache for ${walletCacheKey}: ${lastTxs.length} txs`);
                return this.storage.storeTxHistoryStreamV8(walletCacheKey, streamKey, lastTxs, next);
              }

              lastTxs = inTxs;
              return next();
            });
          });
        },
        next => {
          if (opts.reverse) {
            const cachedTxs = _.isNumber(cacheStatus.tipIndex) ? cacheStatus.tipIndex + 1 : 0;
            const totalTxs = cachedTxs + lastTxs.length;
            const oldestFirstSkip = skip;

            // Keep the existing newest-first cache math by translating the requested
            // oldest-first cursor into the equivalent newest-first slice.
            limit = Math.max(0, Math.min(limit, totalTxs - oldestFirstSkip));
            skip = Math.max(0, totalTxs - oldestFirstSkip - limit);
          }

          if (limit === 0) {
            resultTxs = [];
            fromCache = false;
            fromBc = false;
            return next();
          }

          // Case 1.
          //            t -->
          //  | Old TXS    | ======= LAST TXS ========== \
          //                     ^skip+limit       ^skip

          // Do we have enough results in last txs?
          if (lastTxs.length >= skip + limit) {
            resultTxs = lastTxs.slice(skip, skip + limit);
            fromCache = false;
            fromBc = true;
            return next();
          }
          // Case 2.
          // compose result (if the wallet has move that `limit`txs)
          //            t -->
          //  | Old TXS    |  [x]======= LAST TXS ==========[0] \
          //       ^skip+limit       ^skip
          if (lastTxs.length >= skip) {
            resultTxs = lastTxs.slice(skip); // grab from skip to the end.

            skip = 0;
            limit -= resultTxs.length;
            fromBc = resultTxs.length > 0;
          } else {
            // Case 3.
            //            t -->
            //  | Old TXS ------------------ | ======= LAST TXS ========== \
            //       ^skip+limit       ^skip

            skip -= lastTxs.length;
          }
          // Complete result
          this.storage.getTxHistoryCacheV8(walletCacheKey, skip, limit, (err, oldTxs) => {
            if (err) {
              return next(err);
            }

            if (oldTxs.length) {
              fromCache = true;
            }

            // update confirmations from height
            for (const x of oldTxs) {
              if (x.blockheight > 0 && bcHeight >= x.blockheight) {
                x.confirmations = bcHeight - x.blockheight + 1;
              }
            }

            resultTxs = resultTxs.concat(oldTxs);
            return next();
          });
        },
        next => {
          if (streamData) {
            return next();
          }
          // We have now TXs from 'tipHeight` to end in `lastTxs`.
          // Store hard confirmed TXs
          // confirmations here is bcHeight - tip + 1, so OK.
          let CONFIRMATIONS_TO_START_CACHING = Defaults.CONFIRMATIONS_TO_START_CACHING;
          if (Constants.CONFIRMATIONS_TO_START_CACHING[wallet.chain] != null) {
            CONFIRMATIONS_TO_START_CACHING = Constants.CONFIRMATIONS_TO_START_CACHING[wallet.chain];
          }

          txsToCache = lastTxs.filter(i => {
            if (i.confirmations < CONFIRMATIONS_TO_START_CACHING) {
              return false;
            }
            if (!cacheStatus.tipHeight) return true;

            return i.blockheight > cacheStatus.tipHeight;
          });

          logger.debug(`Found ${lastTxs.length} new txs. Caching ${txsToCache.length}`);
          if (!txsToCache.length) {
            return next();
          }

          const updateHeight = bcHeight - CONFIRMATIONS_TO_START_CACHING;
          this.storage.storeTxHistoryCacheV8(walletCacheKey, cacheStatus.tipIndex, txsToCache, updateHeight, next);
        }
      ],
      err => {
        if (err) return cb(err);
        if (opts.reverse) {
          resultTxs.reverse();
        }
        return cb(null, {
          items: resultTxs,
          fromCache,
          fromBc,
          useStream: !!streamData
        });
      }
    );
  }

  /**
   * Retrieves all transactions (incoming & outgoing)
   * Times are in UNIX EPOCH
   *
   * @param {Object} opts
   * @param {Number} opts.skip (defaults to 0)
   * @param {Number} opts.limit
   * @param {Boolean} opts.reverse[=false] - Return oldest transactions first.
   * @param {String} opts.tokenAddress ERC20 Token Contract Address
   * @param {String} opts.multisigContractAddress MULTISIG ETH Contract Address
   * @param {Number} opts.includeExtendedInfo[=false] - Include all inputs/outputs for every tx.
   * @returns {TxProposal[]} Transaction proposals, newer first unless opts.reverse is set
   */
  getTxHistory(opts, cb) {
    opts = opts || {};

    // 50 is accepted by insight.
    // TODO move it to a bigger number with v8 is fully deployed
    opts.limit = !Utils.isNumber(opts.limit) ? 50 : Number(opts.limit);
    if (opts.limit > Defaults.HISTORY_LIMIT) return cb(Errors.HISTORY_LIMIT_EXCEEDED);

    this.getWallet({}, (err, wallet: Wallet) => {
      if (err) return cb(err);

      if (wallet.scanStatus == 'error') return cb(Errors.WALLET_NEED_SCAN);

      if (wallet.scanStatus == 'running') return cb(Errors.WALLET_BUSY);

      const bc: V8 | undefined = this._getBlockchainExplorer(wallet.chain, wallet.network);
      if (!bc) return cb(new Error('Could not get blockchain explorer instance'));

      const from = opts.skip || 0;
      const to = from + opts.limit;

      async.waterfall(
        [
          next => {
            this.getTxHistoryV8(bc, wallet, opts, from, opts.limit, next);
          },
          (txs: { items: Array<{ time: number }> }, next) => {
            if (!txs || !txs.items?.length) {
              return next();
            }
            // TODO optimize this...
            // Fetch all proposals in [t - 7 days, t + 1 day]
            const minTs = _.minBy(txs.items, 'time')!.time - 7 * 24 * 3600;
            const maxTs = _.maxBy(txs.items, 'time')!.time + 1 * 24 * 3600;

            async.parallel(
              [
                done => {
                  this.storage.fetchTxs(
                    this.walletId,
                    {
                      minTs,
                      maxTs
                    },
                    done,
                    wallet
                  );
                },
                done => {
                  this.storage.fetchTxNotes(
                    this.walletId,
                    {
                      minTs
                    },
                    done,
                    wallet
                  );
                }
              ],
              (err, res) => {
                return next(err, {
                  txs,
                  txps: res![0],
                  notes: res![1]
                });
              }
            );
          }
        ],
        (err, res: any) => {
          if (err) return cb(err);
          if (!res) return cb(null, []);
          // TODO we are indexing everything again, each query.
          const indexedProposals = _.keyBy(res.txps, 'txid');
          const indexedNotes = _.keyBy(res.notes, 'txid');

          const finalTxs = res.txs.items.map(tx => {
            WalletService._addProposalInfo(tx, indexedProposals, opts);
            WalletService._addNotesInfo(tx, indexedNotes);
            return tx;
          });
          this.tagLowFeeTxs(wallet, finalTxs, err => {
            if (err) this.logw('Failed to tag unconfirmed with low fee:', err);

            if (res.txs.fromCache) {
              let p = '';
              if (res.txs.fromBc) {
                p = 'Partial';
              }
              this.logd(`${p} History from cache ${from}/${to}: ${finalTxs.length} txs`);
            } else {
              this.logd(`History from bc ${from}/${to}: ${finalTxs.length} txs`);
            }
            return cb(null, finalTxs, !!res.txs.fromCache, !!res.txs.useStream);
          });
        }
      );
    });
  }

  /**
   * Scan the blockchain looking for addresses having some activity
   *
   * @param {Object} opts
   * @param {Boolean} opts.includeCopayerBranches (defaults to false)
   * @param {Boolean} opts.startingStep (estimate address number magniture (dflt to 1k), only
   * @param {Number} opts.startIdx (optional) start scanning from this index
   * for optimization)
   */
  scan(opts, cb) {
    opts = opts || {};
    opts.startingStep = opts.startingStep || 1000;

    this.getWallet({}, (err, wallet: Wallet) => {
      if (err) return cb(err);
      if (!wallet.isComplete()) return cb(Errors.WALLET_NOT_COMPLETE);

      // OCT2018: We dont allow copayer's BIP45 addr scanning anymore (for performance)
      // for BIP44 wallets.
      if (wallet.derivationStrategy === Constants.DERIVATION_STRATEGIES.BIP44) {
        opts.includeCopayerBranches = false;
      }

      // no powerScan when scanning copayer Branches
      if (opts.includeCopayerBranches) {
        opts.startingStep = 1;
      }

      this.storage.clearWalletCache(this.walletId, () => {
        // do not scan single address UTXO wallets.
        if (wallet.singleAddress && ChainService.isUTXOChain(wallet.chain)) return cb();

        this._runLocked(cb, cb => {
          wallet.scanStatus = 'running';
          this.storage.storeWallet(wallet, err => {
            if (err) return cb(err);

            const bc = this._getBlockchainExplorer(wallet.chain, wallet.network);
            if (!bc) return cb(new Error('Could not get blockchain explorer instance'));
            opts.bc = bc;

            const scanComplete = error => {
              this.storage.fetchWallet(wallet.id, (err, wallet: Wallet) => {
                if (err) return cb(err);
                wallet.scanStatus = error ? 'error' : 'success';
                this.storage.storeWallet(wallet, err => {
                  return cb(error || err);
                });
              });
            };

            if (!ChainService.isUTXOChain(wallet.chain)) {
              // non-UTXO chain "scan" is just a resync
              return this.syncWallet(wallet, scanComplete);
            }

            if (Number.isInteger(opts.startIdx)) {
              wallet.addressManager.receiveAddressIndex = opts.startIdx;
              wallet.addressManager.changeAddressIndex = opts.startIdx;
            }

            let step = opts.startingStep;
            async.doWhilst(
              next => {
                this._runScan(wallet, step, opts, next);
              },
              () => {
                step = step / 10;
                return step >= 1;
              },
              scanComplete
            );
          });
        });
      });
    });
  }

  _runScan(wallet: Wallet, step, opts, cb) {
    const scanBranch = (wallet: Wallet, derivator, cb) => {
      let inactiveCounter = 0;
      const allAddresses: Address[] = [];

      let gap: number = Defaults.SCAN_ADDRESS_GAP;

      // when powerScanning, we just accept gap<=3
      if (step > 1) {
        gap = Math.min(gap, 3);
      }

      async.whilst(
        () => {
          //      this.logi('Scanning addr branch: %s index: %d gap %d step %d', derivator.id, derivator.index(), inactiveCounter, step);
          return inactiveCounter < gap;
        },
        next => {
          const address = derivator.derive();

          opts.bc.getAddressActivity(address.address, (err, activity) => {
            if (err) return next(err);
            //       console.log('[server.js.3779:address:] SCANING:' + address.address+ ':'+address.path + " :" + !!activity); //TODO

            allAddresses.push(address);
            inactiveCounter = activity ? 0 : inactiveCounter + 1;
            return next();
          });
        },
        err => {
          derivator.rewind(gap);
          return cb(err, allAddresses.slice(0, -gap));
        }
      );
    };

    const derivators: { id: string; derive: () => Address; index: () => number; rewind: (n) => void; getSkippedAddress?: () => Address | undefined }[] = [];
    for (const isChange of [false, true]) {
      derivators.push({
        id: wallet.addressManager.getBaseAddressPath(isChange),
        derive: () => wallet.createAddress(isChange, step),
        index: () => wallet.addressManager.getCurrentIndex(isChange),
        rewind: (n) => wallet.addressManager.rewindIndex(isChange, step, n),
        getSkippedAddress: () => wallet.getSkippedAddress()
      });
      if (opts.includeCopayerBranches) {
        for (const copayer of wallet.copayers) {
          if (copayer.addressManager) {
            derivators.push({
              id: copayer.addressManager.getBaseAddressPath(isChange),
              derive: () => copayer.createAddress(wallet, isChange),
              index: () => copayer.addressManager.getCurrentIndex(isChange),
              rewind: (n) => copayer.addressManager.rewindIndex(isChange, step, n)
            });
          }
        }
      }
    }

    async.eachSeries(
      derivators,
      (derivator, next) => {
        let addresses: Address[] = [];
        scanBranch(wallet, derivator, (err, scannedAddresses) => {
          if (err) return next(err);
          addresses = addresses.concat(scannedAddresses);

          if (step > 1) {
            this.logd('Deriving addresses for scan steps gaps DERIVATOR:' + derivator.id);

            let addr;
            while ((addr = derivator.getSkippedAddress?.())) {
              addresses.push(addr);
            }
            // this.logi(i + ' addresses were added.');
          }

          const reprocess = Number.isInteger(opts.startIdx);
          this._store(wallet, addresses, next, reprocess, reprocess);
        });
      },
      cb
    );
  }

  /**
   * Start a scan process.
   *
   * @param {Object} opts
   * @param {Boolean} opts.includeCopayerBranches (defaults to false)
   * @param {Number} opts.startIdx (optional) address derivation path start index (support agents only)
   */
  startScan(opts, cb) {
    const scanFinished = err => {
      const data = {
        result: err ? 'error' : 'success',
        error: undefined
      };
      if (err) data.error = err;
      this._notify('ScanFinished', data, {
        isGlobal: true
      });
    };

    this.getWallet({}, (err, wallet: Wallet) => {
      if (err) return cb(err);
      if (!wallet.isComplete()) return cb(Errors.WALLET_NOT_COMPLETE);

      // do not scan single address UTXO wallets.
      if (wallet.singleAddress && ChainService.isUTXOChain(wallet.chain)) return cb();

      setTimeout(() => {
        wallet.beRegistered = false;
        this.storage.deregisterWallet(wallet.id, () => {
          this.scan(opts, scanFinished);
        });
      }, 100);

      return cb(null, {
        started: true
      });
    });
  }

  /**
   * Returns exchange rate for the specified currency & timestamp.
   * @param {Object} opts
   * @param {string} opts.code - Currency ISO code.
   * @param {Date} [opts.ts] - A timestamp to base the rate on (default Date.now()).
   * @param {String} [opts.provider] - A provider of exchange rates (default 'BitPay').
   * @returns {Object} rates - The exchange rate.
   */
  getFiatRate(opts, cb) {
    if (!checkRequired(opts, ['code'], cb)) return;

    this.fiatRateService.getRate(opts, (err, rate) => {
      if (err) return cb(err);
      return cb(null, rate);
    });
  }

  /**
   * Returns exchange rates of the supported fiat currencies for all coins.
   * @param {Object} opts
   * @param {String} [opts.code] - Currency ISO code (e.g: USD, EUR, ARS).
   * @param {Date} [opts.ts] - A timestamp to base the rate on (default Date.now()).
   * @param {String} [opts.provider] - A provider of exchange rates (default 'BitPay').
   * @returns {Array} rates - The exchange rate.
   */
  getFiatRates(opts, cb) {
    if (isNaN(opts.ts) || Array.isArray(opts.ts)) return cb(new ClientError('Invalid timestamp'));

    this.fiatRateService.getRates(opts, (err, rates) => {
      if (err) return cb(err);
      return cb(null, rates);
    });
  }

  /**
   * Returns exchange rates of the supported fiat currencies for the specified coin.
   * @param {Object} opts
   * @param {String} opts.coin - The coin requested (btc, bch, eth, xrp, , ltc).
   * @param {String} [opts.code] - Currency ISO code (e.g: USD, EUR, ARS).
   * @param {Date} [opts.ts] - A timestamp to base the rate on (default Date.now()).
   * @param {String} [opts.provider] - A provider of exchange rates (default 'BitPay').
   * @returns {Array} rates - The exchange rate.
   */
  getFiatRatesByCoin(opts, cb) {
    if (!checkRequired(opts, ['coin'], cb)) return;
    if (isNaN(opts.ts) || Array.isArray(opts.ts)) return cb(new ClientError('Invalid timestamp'));

    this.fiatRateService.getRatesByCoin(opts, (err, rate) => {
      if (err) return cb(err);
      return cb(null, rate);
    });
  }

  /**
   * Returns historical exchange rates for the specified currency & timestamp range.
   * @param {Object} opts
   * @param {string} opts.code - Currency ISO code.
   * @param {Date} opts.ts - The oldest timestamp in the range to Date.now().
   * @param {String} [opts.provider] - A provider of exchange rates (default 'BitPay').
   * @returns {Object} rates - The exchange rate.
   */
  getHistoricalRates(opts, cb) {
    if (!checkRequired(opts, ['code'], cb)) return;

    this.fiatRateService.getHistoricalRates(opts, (err, rates) => {
      if (err) return cb(err);
      return cb(null, rates);
    });
  }

  /**
   * Subscribe this copayer to the Push Notifications service using the specified token.
   * @param {Object} opts
   * @param {string} opts.token - The token representing the app/device.
   * @param {string} [opts.packageName] - The restricted_package_name option associated with this token.
   * @param {string} [opts.platform] - The platform associated with this token.
   * @param {string} [opts.walletId] - The walletId associated with this token.
   */
  pushNotificationsSubscribe(opts, cb) {
    if (!checkRequired(opts, ['token'], cb)) return;
    const sub = PushNotificationSub.create({
      copayerId: this.copayerId,
      token: opts.token,
      packageName: opts.packageName,
      platform: opts.platform,
      walletId: opts.walletId
    });

    this.storage.storePushNotificationSub(sub, cb);
  }

  /**
   * Subscribe this copayer to the Push Notifications service using the specified token.
   * @param {Object} opts
   * @param {string} opts.externalUserId - The token representing the app/device. - Braze
   * @param {string} [opts.packageName] - The restricted_package_name option associated with this token.
   * @param {string} [opts.platform] - The platform associated with this token.
   * @param {string} [opts.walletId] - The walletId associated with this token.
   */
  pushNotificationsBrazeSubscribe(opts, cb) {
    if (!checkRequired(opts, ['externalUserId'], cb)) return;

    const sub = PushNotificationSub.create({
      copayerId: this.copayerId,
      externalUserId: opts.externalUserId,
      packageName: opts.packageName,
      platform: opts.platform,
      walletId: opts.walletId
    });

    this.storage.storePushNotificationBrazeSub(sub, cb);
  }

  /**
   * Unsubscribe this copayer to the Push Notifications service using the specified token.
   * @param {Object} opts
   * @param {string} opts.token - The token representing the app/device.
   */
  pushNotificationsUnsubscribe(opts, cb) {
    if (!checkRequired(opts, ['token'], cb)) return;

    this.storage.removePushNotificationSub(this.copayerId, opts.token, cb);
  }

  /**
   * Unsubscribe this copayer to the Push Notifications service using the specified token.
   * @param {Object} opts
   * @param {string} opts.externalUserId - The token representing the app/device. // Braze
   */
  pushNotificationsBrazeUnsubscribe(opts, cb) {
    if (!checkRequired(opts, ['externalUserId'], cb)) return;

    this.storage.removePushNotificationBrazeSub(this.copayerId, opts.externalUserId, cb);
  }

  /**
   * Subscribe this copayer to the specified tx to get a notification when the tx confirms.
   * @param {Object} opts
   * @param {string|string[]} opts.txid - A 64-digit hex transaction ID with an optional 0x prefix, or a bounded array of IDs.
   */
  txConfirmationSubscribe(opts, cb) {
    if (!checkRequired(opts, ['txid'], cb)) return;

    const txids = Array.isArray(opts.txid) ? opts.txid : [opts.txid];
    if (!txids.length || txids.length > Defaults.MAX_TX_CONFIRMATION_SUBS_PER_REQUEST) {
      return cb(new ClientError(`Provide between 1 and ${Defaults.MAX_TX_CONFIRMATION_SUBS_PER_REQUEST} transaction IDs.`));
    }

    const uniqueTxids = new Set<string>();
    for (const txid of txids) {
      if (typeof txid !== 'string' || !/^(?:0x)?[0-9a-f]{64}$/i.test(txid)) {
        return cb(new ClientError('Invalid transaction ID.'));
      }
      uniqueTxids.add(txid);
    }

    async.eachSeries([...uniqueTxids], (txid, next) => {
      const sub = TxConfirmationSub.create({
        copayerId: this.copayerId,
        walletId: this.walletId,
        txid,
        amount: opts.amount,
        isCreator: true
      });

      this.storage.storeTxConfirmationSub(sub, next);
    }, cb);
  }

  /**
   * Unsubscribe this copayer to the Push Notifications service using the specified token.
   * @param {Object} opts
   * @param {string} opts.txid - The txid of the tx to be notified of.
   */
  txConfirmationUnsubscribe(opts, cb) {
    if (!checkRequired(opts, ['txid'], cb)) return;

    this.storage.removeTxConfirmationSub(this.copayerId, opts.txid, cb);
  }

  /**
   * Get External Services configuration based on the users location and their current version of the app
   * @param {Object} opts
   * @param {string} opts.currentAppVersion - (Optional) The version of the app from which the user is connected.
   * @param {string} opts.currentLocationCountry - (Optional) Country where the user is currently located.
   * @param {string} opts.currentLocationState - (Optional) State where the user is currently located.
   * @param {string} opts.bitpayIdLocationCountry - (Optional) Country registered as address of the user logged in with BitpayId.
   * @param {string} opts.bitpayIdLocationState - (Optional) State registered as address of the user logged in with BitpayId.
   * @param {Object} opts.platform - (Optional) Operating system and version of the user's device.
   */
  getServicesData(opts, cb) {
    const externalServicesConfig: ExternalServicesConfig = _.cloneDeep(config.services);

    const isLoggedIn = !!opts?.bitpayIdLocationCountry;

    // Swap crypto rules
    const swapUsaBannedStates = ['HI', 'LA', 'NY'];

    if (
      // Logged in with bitpayId
      (['US', 'USA'].includes(opts?.bitpayIdLocationCountry?.toUpperCase()) && swapUsaBannedStates.includes(opts?.bitpayIdLocationState?.toUpperCase())) ||
      // Logged out (IP restriction)
      (!isLoggedIn && ['US', 'USA'].includes(opts?.currentLocationCountry?.toUpperCase()) && swapUsaBannedStates.includes(opts?.currentLocationState?.toUpperCase()))
    ) {
      externalServicesConfig.swapCrypto = { ...externalServicesConfig.swapCrypto, ...{ disabled: true, disabledMessage: 'Swaps are currently unavailable in your area.' } };
    }

    if (opts?.platform?.os === 'ios' && opts?.currentAppVersion === '14.11.5') {
      externalServicesConfig.swapCrypto = { ...externalServicesConfig.swapCrypto, ...{ disabled: true, disabledTitle: 'Unavailable', disabledMessage: 'Swaps are currently unavailable in your area.' } };
    }

    // Buy crypto rules
    const buyCryptoUsaBannedStates = ['NY'];
    if (
      // Logged in with bitpayId
      (['US', 'USA'].includes(opts?.bitpayIdLocationCountry?.toUpperCase()) && buyCryptoUsaBannedStates.includes(opts?.bitpayIdLocationState?.toUpperCase())) ||
      // Logged out (IP restriction)
      (!isLoggedIn && ['US', 'USA'].includes(opts?.currentLocationCountry?.toUpperCase()) && buyCryptoUsaBannedStates.includes(opts?.currentLocationState?.toUpperCase()))
    ) {
      externalServicesConfig.buyCrypto = { ...externalServicesConfig.buyCrypto, ...{ disabled: true, disabledTitle: 'Unavailable', disabledMessage: 'This service is currently unavailable in your area.' } };
    }

    // Sell crypto rules
    const sellCryptoUsaBannedStates = ['NY'];
    if (
      // Logged in with bitpayId
      (['US', 'USA'].includes(opts?.bitpayIdLocationCountry?.toUpperCase()) && sellCryptoUsaBannedStates.includes(opts?.bitpayIdLocationState?.toUpperCase())) ||
      // Logged out (IP restriction)
      (!isLoggedIn && ['US', 'USA'].includes(opts?.currentLocationCountry?.toUpperCase()) && sellCryptoUsaBannedStates.includes(opts?.currentLocationState?.toUpperCase()))
    ) {
      externalServicesConfig.sellCrypto = { ...externalServicesConfig.sellCrypto, ...{ disabled: true, disabledTitle: 'Unavailable', disabledMessage: 'This service is currently unavailable in your area.' } };
    }

    return cb(null, externalServicesConfig);
  }

  checkServiceAvailability(req): boolean {
    if (!checkRequired(req.body, ['service', 'opts'])) {
      throw new ClientError('checkServiceAvailability request missing arguments');
    }

    let serviceEnabled: boolean;

    switch (req.body.service) {
      case '1inch':
        if (req.body.opts?.country?.toUpperCase() === 'US') {
          serviceEnabled = false;
        } else {
          serviceEnabled = true;
        }
        break;

      default:
        serviceEnabled = true;
        break;
    }

    return serviceEnabled;
  }

  getSpenderApprovalWhitelist(cb) {
    if (Services.ERC20_SPENDER_APPROVAL_WHITELIST) {
      return cb(null, Services.ERC20_SPENDER_APPROVAL_WHITELIST);
    } else {
      return cb(new Error('Could not get ERC20 spender approval whitelist'));
    }
  }

  /**
   * Clear wallet cache
   * @param {Object} opts
   * @param {String} opts.tokenAddress (optional) - Token address
   * @returns {Boolean}
   */
  clearWalletCache(opts): Promise<boolean> {
    return new Promise(resolve => {
      const cacheKey = this.walletId + (opts.tokenAddress ? '-' + opts.tokenAddress : '');
      this.storage.clearWalletCache(cacheKey, () => {
        resolve(true);
      });
    });
  }

  async getFlags(opts: { account: number }) {
    try {
      const wallet = await util.promisify(this.getWallet).call(this, {});
      if (wallet.chain !== 'xrp') throw new Error('Flags are only supported for XRP wallets');

      const addresses = await util.promisify(this.storage.fetchAddresses).call(this.storage, this.walletId);
      const addressObj = addresses.find(a => a.path === `m/0/${opts.account || 0}`);
      if (!addressObj) throw new Error('Could not find address for account ' + opts.account);

      const bc = this._getBlockchainExplorer(wallet.chain, wallet.network);
      if (!bc) throw new Error('Could not get blockchain explorer instance');

      const address = addressObj.address.split(':')[0]; // Remove testnet suffix
      const flags = await bc.getFlags({ address });
      return flags;
    } catch (err) {
      this.logw('Error getting flags: %o', err);
      throw err;
    }
  }

  static upgradeNeeded(
    paths: Upgrade | Upgrade[],
    opts: UpgradeCheckOpts & { clientVersion: string; userAgent: string }
  ) {
    paths = Array.isArray(paths) ? paths : [paths];
    const chain = opts.chain?.toLowerCase();
    const v = Utils.parseVersion(opts.clientVersion);

    let result: boolean | string = false;
    for (const path of paths) {
      switch (path) {
        case UPGRADES.SOL_bwc_$lt_10_10_12:
          result = (
            chain === 'sol' &&
            v?.agent === 'bwc' &&
            (
              Number(v?.major) < 10 ||
              (v?.major == 10 && Number(v?.minor) < 10) ||
              (v?.major == 10 && v?.minor == 10 && Number(v?.patch) < 12)
            )
          );
          break;
        case UPGRADES.BCH_bwc_$lt_8_3_multisig:
          result = (
            opts.n != null && opts.n > 1 &&
            chain === 'bch' &&
            v?.agent === 'bwc' &&
            (
              Number(v?.major) < 8 ||
              (v.major == 8 && Number(v?.minor) < 3)
            )
          )
            ? 'BWC clients < 8.3 are no longer supported for multisig BCH wallets.'
            : false;
          break;
        case UPGRADES.bwc_$lt_8_4_multisig_purpose48:
          result = (
            opts.n != null && opts.n > 1 &&
            !!opts.usePurpose48 &&
            v?.agent === 'bwc' &&
            (Number(v?.major) < 8 || (v.major == 8 && Number(v?.minor) < 4))
          );
          break;
        case UPGRADES.bwc_$lt_8_17_multisig_p2wsh:
          result = (
            opts.n != null && opts.n > 1 &&
            opts.addressType?.toLowerCase() === 'p2wsh' &&
            v?.agent === 'bwc' &&
            (Number(v?.major) < 8 || (v.major == 8 && Number(v?.minor) < 17))
          );
          break;
        case UPGRADES.version_$gt_maxTxpVersion:
          result = parseInt(opts.version as string) > parseInt(opts.maxTxpVersion as string);
          break;
        case UPGRADES.BCH_schnorr:
          result = (opts.signingMethod === 'schnorr' && !opts.supportBchSchnorr);
          break;
        case UPGRADES.bwc_$lt_1_2:
          result = (
            v?.agent === 'bwc' &&
            (v?.major == 0 || (v?.major == 1 && Number(v?.minor) < 2))
          )
            ? 'BWC clients < 1.2 are no longer supported.'
            : false;
          break;
        default:
          throw new Error('Unknown upgrade path');
      }
      if (result) {
        logger.warn(`Upgrade needed: ${path} | ${opts.clientVersion} | ${opts.userAgent}`);
        break; // Stop checking other upgrade paths
      }
    }
    // No upgrade needed
    return result;
  }

  _upgradeNeeded(
    paths: Upgrade | Upgrade[],
    opts?: UpgradeCheckOpts
  ) {
    opts = opts || {};
    const _opts = {
      ...opts,
      clientVersion: this.clientVersion,
      userAgent: this.userAgent
    };
    return WalletService.upgradeNeeded(paths, _opts);
  }

  // Moralis services
  moralisGetWalletTokenBalances(req): Promise<any> {
    return new Promise(async (resolve, reject) => {
      try {
        const response = await Moralis.EvmApi.token.getWalletTokenBalances({
          address: req.body.address,
          chain: req.body.chain,
          toBlock: req.body.toBlock,
          tokenAddresses: req.body.tokenAddresses,
          excludeSpam: req.body.excludeSpam,
        });

        return resolve(response.raw ?? response);
      } catch (err) {
        reject(err);
      }
    });
  }

  moralisGetTokenAllowance(req): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!config.moralis) return reject(new Error('Moralis missing credentials'));
      if (!checkRequired(req.body, ['address']) && !checkRequired(req.body, ['ownerAddress'])) {
        return reject(new ClientError('moralisGetTokenAllowance request missing arguments'));
      }
      
      const walletAddress = req.body.ownerAddress ?? req.body.address;
      const headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'X-Api-Key': config.moralis.apiKey,
      };

      const qs: string[] = [];
      if (req.body.chain) {
        const chain = req.body.chain;
        const formattedChain = typeof chain === 'number' && Number.isInteger(chain)
          ? `0x${chain.toString(16)}`
          : chain;

        qs.push(`chain=${formattedChain}`);
      }
      if (req.body.cursor) qs.push('cursor=' + req.body.cursor);
      if (req.body.limit) qs.push('limit=' + req.body.limit);

      const URL: string = `https://deep-index.moralis.io/api/v2.2/wallets/${walletAddress}/approvals${qs.length > 0 ? '?' + qs.join('&') : ''}`;

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            return reject(err.body ?? err);
          } else {
            const { spenderAddress, ownerAddress, address } = req.body;

            if (spenderAddress && ownerAddress) {
              // Workaround to keep older versions running
              const spendersList = data?.body?.result;

              if (Array.isArray(spendersList)) {
                const spenderData = spendersList.find(s => 
                  s.spender?.address?.toLowerCase() === spenderAddress.toLowerCase() &&
                  s.token?.address?.toLowerCase() === address.toLowerCase()
                );

                data.body = {
                  allowance: spenderData?.value ?? '0'
                };
              }
            }

            return resolve(data.body ?? data);
          }
        }
      );
    });
  }

  moralisGetNativeBalance(req): Promise<any> {
    return new Promise(async (resolve, reject) => {
      try {
        const response = await Moralis.EvmApi.balance.getNativeBalance({
          address: req.body.address,
          chain: req.body.chain,
          toBlock: req.body.toBlock,
        });

        return resolve(response.raw ?? response);
      } catch (err) {
        reject(err);
      }
    });
  }

  moralisGetTokenPrice(req): Promise<any> {
    return new Promise(async (resolve, reject) => {
      try {
        const response = await Moralis.EvmApi.token.getTokenPrice({
          address: req.body.address,
          chain: req.body.chain,
          include: req.body.include,
          exchange: req.body.exchange,
          toBlock: req.body.toBlock,
        });

        return resolve(response.raw ?? response);
      } catch (err) {
        reject(err);
      }
    });
  }

  moralisGetMultipleERC20TokenPrices(req): Promise<any> {
    return new Promise(async (resolve, reject) => {
      try {
        const response = await Moralis.EvmApi.token.getMultipleTokenPrices({
          chain: req.body.chain,
          include: req.body.include,
        }, {
          tokens: req.body.tokens,
        });

        return resolve(response.raw ?? response);
      } catch (err) {
        reject(err);
      }
    });
  }

  moralisGetERC20TokenBalancesWithPricesByWallet(req): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!config.moralis) return reject(new Error('Moralis missing credentials'));
      if (!checkRequired(req.body, ['address'])) {
        return reject(new ClientError('moralisGetERC20TokenBalancesWithPricesByWallet request missing arguments'));
      }

      const headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'X-Api-Key': config.moralis.apiKey,
      };

      const qs: string[] = [];
      if (req.body.chain) qs.push('chain=' + req.body.chain);
      if (req.body.toBlock) qs.push('to_block=' + req.body.toBlock);
      if (req.body.tokenAddresses) qs.push('token_addresses=' + req.body.tokenAddresses);
      if (req.body.excludeSpam) qs.push('exclude_spam=' + req.body.excludeSpam);
      if (req.body.cursor) qs.push('cursor=' + req.body.cursor);
      if (req.body.limit) qs.push('limit=' + req.body.limit);
      if (req.body.excludeNative) qs.push('exclude_native=' + req.body.excludeNative);

      const URL: string = `https://deep-index.moralis.io/api/v2.2/wallets/${req.body.address}/tokens${qs.length > 0 ? '?' + qs.join('&') : ''}`;

      this.request.get(
        URL,
        {
          headers,
          json: true
        },
        (err, data) => {
          if (err) {
            return reject(err.body ?? err);
          } else {
            return resolve(data.body ?? data);
          }
        }
      );
    });
  }

  moralisGetTransactionVerbose(req): Promise<any> {
    return new Promise(async (resolve, reject) => {
      try {
        const response = await Moralis.EvmApi.transaction.getTransactionVerbose({
          transactionHash: req.body.transactionHash,
          chain: req.body.chain,
        });

        return resolve(response?.raw ?? response);
      } catch (err) {
        reject(err);
      }
    });
  }

  moralisGetMultipleSolTokenPrices(req): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!config.moralis) return reject(new Error('Moralis missing credentials'));
      if (!checkRequired(req.body, ['addresses']) || !Array.isArray(req.body.addresses)) {
        return reject(new ClientError('moralisGetMultipleSolTokenPrices request missing arguments'));
      }

      const network = req.body.network === 'devnet' ? 'devnet' : 'mainnet';
      const headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'X-Api-Key': config.moralis.apiKey,
      };

      const URL: string = `https://solana-gateway.moralis.io/token/${network}/prices`;

      this.request.post(
        URL,
        {
          headers,
          body: { addresses: req.body.addresses },
          json: true
        },
        (err, data) => {
          if (err) {
            return reject(err.body ?? err);
          } else {
            return resolve(data.body ?? data);
          }
        }
      );
    });
  }

  moralisGetSolWalletPortfolio(req): Promise<any> {
    return new Promise(async (resolve, reject) => {
      let network;
      const chain = req.body.network ?? req.body.chain ?? undefined;

      const formattedChain = typeof chain === 'number' && Number.isInteger(chain)
        ? `0x${chain.toString(16)}`
        : chain;

      switch (formattedChain) {
        case '0x65':
        case 'devnet':
          network = 'devnet';
          break;
        case '0x66':
        case 'testnet':
          network = 'testnet';
          break;
        default:
          network = 'mainnet';
          break;
      }

      try {
        // https://solana-gateway.moralis.io/account/:network/:address/portfolio
        const response = await Moralis.SolApi.account.getPortfolio({
          address: req.body.address,
          network,
        });

        return resolve(response.raw ?? response);
      } catch (err) {
        reject(err);
      }
    });
  }
}

export function checkRequired(obj, args, cb?: (e: any) => void) {
  const missing = Utils.getMissingFields(obj, args);
  if (!missing.length) {
    return true;
  }

  if (typeof cb === 'function') {
    return cb(new ClientError('Required argument: ' + missing[0] + ' missing.'));
  }

  return false;
}

export const UPGRADES = {
  SOL_bwc_$lt_10_10_12: 'SOL:bwc<10.10.12',
  BCH_bwc_$lt_8_3_multisig: 'BCH:bwc<8.3:multisig',
  bwc_$lt_8_4_multisig_purpose48: 'bwc<8.4:multisig:purpose48',
  bwc_$lt_8_17_multisig_p2wsh: 'bwc<8.17:multisig:p2wsh',
  version_$gt_maxTxpVersion: 'version>maxTxpVersion',
  BCH_schnorr: 'BCH:schnorr',
  bwc_$lt_1_2: 'bwc<1.2',
} as const;

type Upgrade = typeof UPGRADES[keyof typeof UPGRADES];

export interface JoinWalletOpts {
  /** The wallet id. */
  walletId: string;
  /** The expected coin for this wallet (btc, bch, eth, doge, ltc). Default: btc */
  coin?: string;
  /** The expected chain for this wallet (btc, bch, eth, doge, ltc). Default: btc */
  chain?: string;
  /** The copayer name. */
  name: string;
  /** Extended Public Key for this copayer */
  xPubKey: string;
  /** Public key from a hardware device for this copayer */
  hardwareSourcePublicKey?: string;
  /** Public key from the client for this wallet */
  clientDerivedPublicKey?: string;
  /** Public Key used to check requests from this copayer. */
  requestPubKey: string;
  /** Signature proving knowledge of the wallet secret for this copayer. */
  copayerSignature: string;
  /** Custom data for this copayer. */
  customData?: string;
  /** Simulate the action but do not change server state. */
  dryRun?: boolean;
  /** The chain used for TSS key generation. */
  tssKeygenChain?: string;
};