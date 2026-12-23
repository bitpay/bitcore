import { EventEmitter } from 'events';
import { BitcoreLib } from '@bitpay-labs/crypto-wallet-core';
import { Constants } from './common/constants';
import { Utils } from './common/utils';
import { Errors } from './errors/errordefinitions';
import logger from './logger';
import { TssKeyGenModel } from './model/tsskeygen';
import { TssSigGenModel } from './model/tsssign';
import { WalletService, checkRequired } from './server';
import { Storage } from './storage';
import type { INotification } from './model/notification';
import type { ITssKeyMessageObject } from './model/tsskeygen';
import type { ITssSigMessageObject } from './model/tsssign';

type SessionHandler = (message: INotification) => Promise<void>;

const sessionRegistry = new Map<string, Set<SessionHandler>>();
let dispatcherRegistered = false;

/** Signing session IDs are unique only within a wallet, so signing sessions are keyed by wallet too (keygen sessions have none) */
function sessionKey(type: string, id: string | number, walletId?: string): string {
  return JSON.stringify([type, id, walletId ?? null]);
}

function dispatchSessionMessage(message: INotification): void {
  const handlers = sessionRegistry.get(sessionKey(message.type, message.id, message.walletId));
  for (const notify of [...(handlers ?? [])]) {
    void notify(message).catch(err => {
      logger.error('Error handling TSS session update: %o', err);
    });
  }
}

function subscribeToSession(type: string, id: string, walletId: string | undefined, handler: SessionHandler): () => void {
  if (!dispatcherRegistered) {
    WalletService.getMessageBroker().onMessage(dispatchSessionMessage);
    dispatcherRegistered = true;
  }

  const key = sessionKey(type, id, walletId);
  let handlers = sessionRegistry.get(key);
  if (!handlers) {
    handlers = new Set();
    sessionRegistry.set(key, handlers);
  }
  handlers.add(handler);

  return () => {
    if (!handlers.delete(handler)) {
      return;
    }
    if (handlers.size === 0) {
      sessionRegistry.delete(key);
    }
  };
}

/**
 * Get a bounded wait time in milliseconds for TSS message retrieval. The wait time is bounded between 0 and 20 seconds.
 * If no maxWaitTimeSec is provided, the default is maxSec seconds (default: 20).
 * @param {number} maxWaitTimeSec The value to be bounded
 * @param {number} maxSec The maximum wait time in seconds (default: 20)
 * @param {number} minSec The minimum wait time in seconds (default: 0)
 */
function getBoundedWaitTime(maxWaitTimeSec?: number, maxSec = 20, minSec = 0): number {
  maxWaitTimeSec = Math.max(isNaN(maxWaitTimeSec) ? maxSec : maxWaitTimeSec, minSec);
  const maxWaitTime = Math.min(maxWaitTimeSec, maxSec) * 1000;
  return maxWaitTime;
}

/** True if a MongoDB write failed on a unique index (E11000), e.g. inserting a session id that already exists */
function isDuplicateKeyError(err: any): boolean {
  return err?.code === 11000;
}

/**
 * Common function for listening to the completion of a TSS session's round.
 */
async function listenForSessionComplete<T extends TssKeyGenModel | TssSigGenModel>(params: {
  /** Message type to listen for */
  messageType: typeof TssKeyGenClass.TSS_KEYGEN_MESSAGE_TYPE | typeof TssSignClass.TSS_SIGGEN_MESSAGE_TYPE;
  /** Session to listen for updates */
  session: T;
  /** Wallet that owns the session, for sessions scoped to a wallet */
  walletId?: string;
  /** Function to determine if the round is complete */
  isComplete: (session: T) => boolean;
  /** Function to fetch the latest session state */
  fetchSession: (params: { id: string }) => Promise<T>;
  /** Maximum time (in milliseconds) to wait for the round to complete */
  maxWaitTime: number;
  /** Abort signal to cancel waiting for a complete round */
  abortSignal?: AbortSignal;
}): Promise<T> {
  const { messageType, walletId, isComplete, fetchSession, maxWaitTime, abortSignal } = params;
  let { session } = params;

  const events = new EventEmitter();
  const sessionUpdateHandler = async () => {
    try {
      const _session = await fetchSession({ id: session.id });
      if (isComplete(_session)) {
        unsubscribe();
        events.emit('session', _session);
      }
    } catch (err) {
      // Do not throw on possibly transient db connection errors. At worst, this runs until the maxWaitTime expires
      logger.error('Error fetching updated TSS session: %o - %o', session.id, err);
    }
  };
  const unsubscribe = subscribeToSession(messageType, session.id, walletId, sessionUpdateHandler);
  
  // Listen for session update events over the message broker service
  let timer: NodeJS.Timeout;
  const sessionUpdate = Promise.race([
    new Promise<T>(r => events.once('session', r)),
    new Promise<T>(r => timer = setTimeout(() => { unsubscribe(); r(session); }, maxWaitTime)),
    new Promise<T>((_, j) => abortSignal?.addEventListener('abort', () => { unsubscribe(); j(new Error('Aborted')); }))
  ]);
  sessionUpdate.catch(() => {}); // marks sessionUpdate as "handled" immediately; the await below still sees the rejection

  try {
    // Check for an updated session one last time before awaiting the subscription.
    // This is to prevent a race condition where the update arrives before we start listening for it.
    const _session = await fetchSession({ id: session.id });
    if (isComplete(_session)) {
      session = _session;
    } else if (!abortSignal?.aborted) {
      session = await sessionUpdate;
    }
    return session;
  } finally {
    unsubscribe();
    clearTimeout(timer);
    events.removeAllListeners();
  }
}

class TssKeyGenClass {
  static TSS_KEYGEN_MESSAGE_TYPE = 'TssKeyGenMessage' as const;

  /**
   * Check if a copayer is a participant in a TSS keygen session and return the session.
   * Throws an error if the copayer is not a participant or if the session does not exist.
   */
  async getSessionForCopayer(params: {
    /** Session ID */
    id: string;
    /** Copayer ID of the requesting party */
    copayerId: string;
  }): Promise<TssKeyGenModel> {
    const { id, copayerId } = params;
    const storage = WalletService.getStorage();
    const session = await storage.fetchTssKeyGenSession({ id });
    if (!session) {
      throw Errors.TSS_SESSION_NOT_FOUND;
    }

    const isParticipant = session.participants.includes(copayerId);
    if (!isParticipant) {
      throw Errors.TSS_NON_PARTICIPANT;
    }

    return session;
  }

  async registerParty(params: {
    /** Session ID */
    id: string;
    /** Copayer ID of the requesting party */
    copayerId: string;
    /* Copayer data to register */
    data: {
      /** Party ID */
      partyId: string | number;
      /** Public key/Copayer ID of the party */
      partyPubKey: string;
    };
  }) {
    const { id, copayerId, data } = params;

    const session = await this.getSessionForCopayer({ id, copayerId });
    const reqPartyId = session.participants.indexOf(copayerId);
    if (reqPartyId !== 0) {
      throw Errors.TSS_NON_PARTICIPANT.withMessage('Only the first participant can register a party');
    }

    if (data.partyId == null || isNaN(data.partyId as number)) {
      throw Errors.TSS_INVALID_PARTY_DATA.withMessage(`Invalid partyId: ${data.partyId}`);
    }

    const partyId = parseInt(data.partyId as string);
    const pubKey = data.partyPubKey?.trim();

    if (!(partyId > 0) || !pubKey || pubKey === copayerId || partyId >= session.n) {
      throw Errors.TSS_INVALID_PARTY_DATA.withMessage(`Invalid data for party ${partyId} registration`);
    }

    if (session.authPublicKeys.includes(pubKey)) {
      if (session.authPublicKeys.indexOf(pubKey) === partyId) {
        // Already registered at partyId -> return idempotently
        return;
      } else {
        // Trying to re-register a party that is already registered under a different party ID
        throw Errors.TSS_PARTY_ALREADY_REGISTERED;
      }
    }
    
    // Has party already submitted initial rounds message? (case when this is a re-register)
    if (session.rounds?.[0]?.some(round => round.fromPartyId === partyId)) {
      throw Errors.TSS_ROUNDS_ALREADY_STARTED.withMessage(`Party ${partyId} has already submitted an initial message. Cannot register a new party ${partyId}`);
    }

    const storage = WalletService.getStorage();
    await storage.storeTssKeyGenAuthPublicKey({ id, partyId, authPublicKey: pubKey, __v: session.__v });
  }

  /**
   * Get messages for a given party in a TSS keygen session.
   * Only returns messages if all other parties have sent their messages for the round.
   */
  async getMessagesForParty(params: {
    /** Session */
    session: TssKeyGenModel;
    /** Round number */
    round: number;
    /** Copayer ID of the requesting party */
    copayerId: string;
    /** Maximum time (in seconds) to wait for a complete round */
    maxWaitTimeSec?: number;
    /** Abort signal to cancel waiting for a complete round */
    abortSignal?: AbortSignal;
  }): Promise<{
    messages?: ITssKeyMessageObject[];
    publicKey?: string;
    hasKeyBackup?: boolean;
  }> {
    const { round, copayerId, abortSignal } = params;
    let { session } = params;
    const maxWaitTime = getBoundedWaitTime(params.maxWaitTimeSec);
    
    if (!session.rounds[round]) {
      return {};
    }

    const partyId = session.participants.indexOf(copayerId);
    if (partyId === -1) {
      throw Errors.TSS_NON_PARTICIPANT;
    }

    const isRoundComplete = (session) => {
      const otherPartyMsgs = session.rounds[round].filter(m => m.fromPartyId != partyId);
      return otherPartyMsgs.length === session.n - 1;
    };

    if (!isRoundComplete(session)) {
      const storage = WalletService.getStorage();
      session = await listenForSessionComplete<TssKeyGenModel>({
        messageType: TssKeyGenClass.TSS_KEYGEN_MESSAGE_TYPE,
        session,
        isComplete: isRoundComplete,
        fetchSession: storage.fetchTssKeyGenSession.bind(storage),
        maxWaitTime,
        abortSignal
      });
    }


    // Only return message if all other parties have sent their messages.
    // This is to prevent complexity in TSS session management when processing rounds. There's
    //   no value in partially processing rounds with missing messages and messages can't be
    //   re-processed, so it makes sense to only return messages when the round is complete.
    if (!isRoundComplete(session)) {
      return {};
    }

    const otherPartyMsgs = session.rounds[round].filter(m => m.fromPartyId != partyId);
    const messages = otherPartyMsgs.map(m => m.messages);
    for (const m of messages) {
      m.p2pMessages = m.p2pMessages.filter(m => m.to == partyId);
    }
    return { messages, publicKey: session.sharedPublicKey, hasKeyBackup: !!session.keyShares?.[partyId] };
  }

  /**
   * Process a TSS keygen message. This will create a new session if the message is from party 0 and is for round 0.
   */
  async processMessage(params: {
    /** Session ID */
    id: string;
    /** Submitted message to send to others */
    message: ITssKeyMessageObject;
    /** Number of participants (only required for the initial message from party 0) */
    n?: string | number;
    /** Password for the session */
    password?: string;
    /** Copayer ID of the submitting party */
    copayerId: string;
    /** TSS keygen version */
    version: number;
    /** Time limit for the session in minutes, after which the session expires. Only applies on session initialization */
    timeLimit?: number;
  }): Promise<void> {
    const { id, message, n, password, copayerId, timeLimit } = params;
    if (!id || typeof id !== 'string') {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid id provided: ' + id);
    }
    if (!copayerId || typeof copayerId !== 'string') {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid copayerId provided: ' + copayerId);
    }

    // version was not given by client until 1.1, so fallback to 1.0
    const version = Number(params.version ?? 1.0);
    if (!Number.isFinite(version)) {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid version provided: ' + params.version);
    }
    if (version < Constants.TSS_KEYGEN_SCHEME_VERSION_MIN) {
      throw Errors.UPGRADE_NEEDED;
    }
    if (version > Constants.TSS_KEYGEN_SCHEME_VERSION_MAX) {
      throw Errors.UPGRADE_NEEDED.withMessage('TSS version too new: ' + version);
    }

    const storage = WalletService.getStorage();
    let session = await storage.fetchTssKeyGenSession({ id });

    if (session) {
      if (session.isExpired()) {
        throw Errors.TSS_SESSION_EXPIRED;
      }

      if (!this._isValidBroadcastMessage({ message }) && !this._isValidP2pMessage({ message })) {
        throw Errors.TSS_INVALID_MESSAGE.withMessage('Invalid message provided');
      }

      if (session.schemeVersion != version) {
        throw Errors.TSS_MISMATCH_VERSION.withMessage(`TSS version (${version}) does not match session version (${session.schemeVersion})`);
      }


      if (!session.participants[message.partyId]) {
        if (session.participants.includes(copayerId)) {
          throw Errors.TSS_PARTY_ALREADY_REGISTERED;
        }
        if (!this._checkPassword({ session, password })) {
          throw Errors.TSS_INVALID_PASSWORD;
        }
        // Sanity check for the public key of the participant in the session
        // session.authPublicKeys was not added until version 1.2
        if (session.schemeVersion >= 1.2 && session.authPublicKeys[message.partyId] !== message.publicKey) {
          throw Errors.NOT_AUTHORIZED;
        }
        try {
          await storage.storeTssKeyGenParticipant({ id, partyId: message.partyId, copayerId, __v: session.__v });
        } catch (e) {
          if (e?.message?.startsWith('MONGO_DOC_OUTDATED')) {
            return this.processMessage(params);
          } else if (e?.message?.startsWith('MONGO_DOC_NOT_FOUND')) {
            throw Errors.TSS_SESSION_NOT_FOUND;
          }
          throw e;
        }
      } else if (session.participants[message.partyId] !== copayerId) {
        throw Errors.TSS_NON_PARTICIPANT.withMessage('Incorrect copayerId for this partyId');
      }

      let result = false;
      while (!result) {
        result = await this._pushMessage({ session, message, storage });
        if (!result) {
          session = await storage.fetchTssKeyGenSession({ id });
        }
      }
    } else if (message.round === 0 && message.partyId === 0) {
      if (!this._isValidBroadcastMessage({ message })) {
        throw Errors.TSS_INVALID_MESSAGE.withMessage('Invalid broadcast message provided');
      }
      try {
        await this._initSession({ id, message, n, password, storage, copayerId, version, timeLimit });
      } catch (e) {
        if (isDuplicateKeyError(e)) {
          // The session was created between our fetch and insert, so process the message against it
          return this.processMessage(params);
        }
        throw e;
      }
    } else {
      throw Errors.TSS_SESSION_NOT_FOUND;
    }
  }

  /**
   * Check the password for a TSS keygen session. Returns true if the password is valid or if no password is set for the session.
   */
  private _checkPassword(params: {
    /** TSS keygen session fetched from BWS storage */
    session: TssKeyGenModel;
    /** Password to check */
    password: string;
  }): boolean {
    const { session, password } = params;
    if (!session.joinPassword) {
      return true;
    }
    if (!password) {
      return false;
    }
    const passwordHash = BitcoreLib.crypto.Hash.sha256(Buffer.from(session.id + password)).toString('hex');
    return session.joinPassword === passwordHash;
  }

  /** Validate if the message is a valid broadcast message */
  private _isValidBroadcastMessage(params: { message: ITssKeyMessageObject }) {
    const { message } = params;
    return typeof message?.broadcastMessages?.[0]?.from === 'number' &&
      typeof message?.broadcastMessages?.[0]?.payload?.message === 'string' &&
      typeof message?.broadcastMessages?.[0]?.payload?.signature === 'string';
  }

  /** Validate if the message is a valid P2P message */
  private _isValidP2pMessage(params: { message: ITssKeyMessageObject }) {
    const { message } = params;
    return typeof message?.p2pMessages?.[0]?.from === 'number' &&
      typeof message?.p2pMessages?.[0]?.to === 'number' &&
      typeof message?.p2pMessages?.[0]?.payload?.encryptedMessage === 'string' &&
      typeof message?.p2pMessages?.[0]?.payload?.signature === 'string' &&
      typeof message?.p2pMessages?.[0]?.commitment === 'string';
  }

  /** Initialize a new TSS keygen session */
  private async _initSession(params: {
    /** Session ID */
    id: string;
    /** Broadcast message from party 0 */
    message: ITssKeyMessageObject;
    /** Number of participants */
    n: number | string;
    /** Password needed to join the session */
    password?: string;
    /** TSS keygen version */
    version: number;
    /** BWS storage instance */
    storage: Storage;
    /** Copayer ID of the submitting party (party 0) */
    copayerId: string;
    /** Time limit for the session in minutes, after which the session expires */
    timeLimit?: number;
  }) {
    const { id, message, password, storage, copayerId, version, timeLimit } = params;
    const n = parseInt(params.n as string);
    if (!n || n < 1) {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid n provided: ' + n);
    }

    let passwordHash: string;
    if (password) {
      passwordHash = BitcoreLib.crypto.Hash.sha256(Buffer.from(id + password)).toString('hex');
    }
    
    const doc = TssKeyGenModel.create({
      id,
      message,
      n,
      copayerId,
      passwordHash,
      version: version || 1.0, // Initial version of TSS keygen was 1.0, but BWC didn't pass it in
      timeLimit
    });
    const result = await storage.storeTssKeyGenSession({ doc });
    if (!result.result.ok) {
      logger.error('Failed to store a new TSS key generation session %o %o', id, result);
      throw Errors.TSS_GENERIC_ERROR.withMessage('Failed to store TSS key generation session');
    }
  }

  /**
   * Push a TSS keygen message to the session.
   * This will fail if the round is already complete or if the message is from a party that has already sent a message for the round.
   */
  private async _pushMessage(params: {
    /** TSS keygen session fetched from BWS storage */
    session: TssKeyGenModel;
    /** Message to push to the session */
    message: ITssKeyMessageObject;
    /** BWS storage instance */
    storage: Storage;
  }) {
    const { session, message, storage } = params;
    const { id } = session;
    const { round } = message;

    const currentRound = session.getCurrentRound();
    if (round < currentRound) {
      throw Errors.TSS_ROUND_ALREADY_DONE;
    } else if (round > currentRound) {
      throw Errors.TSS_ROUND_TOO_EARLY;
    }

    const existing = (session.rounds[currentRound] || []).find(m => m.fromPartyId === message.partyId);
    if (existing) {
      throw Errors.TSS_ROUND_MESSAGE_EXISTS;
    }
    
    const messageBroker = WalletService.getMessageBroker();

    try {
      const result = await storage.storeTssKeyGenMessage({ id, message, __v: session.__v });
      if (!result.result.ok) {
        logger.error('Failed to store TSS key generation message %o %o %o', id, result, message);
        throw Errors.TSS_GENERIC_ERROR.withMessage('Failed to store TSS key generation message');
      }
      messageBroker.send({ type: TssKeyGenClass.TSS_KEYGEN_MESSAGE_TYPE, id } as INotification);
      return true;
    } catch (e) {
      if (e?.message?.startsWith('MONGO_DOC_OUTDATED')) {
        return false;
      } else if (e?.message?.startsWith('MONGO_DOC_NOT_FOUND')) {
        throw Errors.TSS_SESSION_NOT_FOUND;
      }
      throw e;
    }
  }

  /** Save the generated public key to the TSS keygen session */
  async storeKey(params: {
    id: string;
    message: {
      publicKey: ITssKeyMessageObject['publicKey'];
      /** Unused - removed support for saving keychain */
      encryptedKeyChain: string;
    };
    /** Unused - only needed for storing the encryptedKeyChain */
    copayerId: string;
  }) {
    const { id, message } = params;
    const { publicKey } = message;
    if (!publicKey) {
      throw Errors.TSS_GENERIC_ERROR.withMessage('No public key provided');
    }
    const storage = WalletService.getStorage();
    const session = await storage.fetchTssKeyGenSession({ id });

    if (!session) {
      throw Errors.TSS_SESSION_NOT_FOUND;
    }

    if (!session.sharedPublicKey) {
      const result = await storage.storeTssKeySharedPubKey({ id, publicKey });

      if (!result.result.ok) {
        logger.error('Failed to store TSS key generation public key %o %o', id, result);
        throw Errors.TSS_GENERIC_ERROR.withMessage('Failed to store TSS key generation public key');
      }
    }

    /**
     * 2026-03-10:
     *  Removing this feature until we decide to support keychain backup to our DB (probably never).
     *  If we ever decide to do this, we may need to add support in BWC for restoring it.
     */

    // if (encryptedKeyChain) {
    //   const partyId = session.participants.indexOf(copayerId);
    //   const result = await storage.storeTssKeyShare({ id, partyId, encryptedKeyChain });

    //   if (!result.result.ok) {
    //     logger.error('Failed to store TSS key generation public key %o %o', id, result);
    //     throw Errors.TSS_GENERIC_ERROR.withMessage('Failed to store TSS key generation public key');
    //   }
    // }
  }

  /**
   * Store the BWS join secret for the TSS keygen session
   * @deprecated Use storeBwsJoinSecrets instead.
   */
  async storeBwsJoinSecret(params: {
    /** Session ID */
    id: string;
    /** BWS join secret */
    secret: string;
    /** Copayer ID of the submitting party (must be the session creator) */
    copayerId: string;
  }) {
    const { id, secret, copayerId } = params;
    if (!secret) {
      throw Errors.TSS_GENERIC_ERROR.withMessage('No BWS join secret provided');
    }
    if (typeof secret !== 'string') {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid BWS join secret provided');
    }
    const storage = WalletService.getStorage();
    const session = await storage.fetchTssKeyGenSession({ id });

    if (!session) {
      throw Errors.TSS_SESSION_NOT_FOUND;
    }

    if (session.participants.indexOf(copayerId) !== 0) {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Only the session creator can store the BWS join secret');
    }

    const result = await storage.storeTssKeyBwsJoinSecret({ id, secret });
    if (!result.result.ok) {
      logger.error('Failed to store TSS key generation BWS join secret %o %o', id, result);
      throw Errors.TSS_GENERIC_ERROR.withMessage('Failed to store TSS key generation BWS join secret');
    }
  }

  /**
   * Store the party-encrypted BWS join secrets for a wallet on `chain`:`network` created with the TSS key.
   * This can be called after the key generation session has expired to create additional wallets (e.g. other EVM chains) for the same key.
   */
  async storeBwsJoinSecrets(params: {
    /** Session ID */
    id: string;
    /** Blockchain (e.g., 'btc', 'eth') */
    chain: string;
    /** Network (e.g., 'livenet', 'testnet') */
    network: string;
    /** Party encrypted BWS join secrets, keyed by partyId or by the party's keygen session copayer ID */
    secrets: { [party: string]: string };
    /** Copayer ID of the submitting party (must be the session creator) */
    copayerId: string;
  }) {
    const { id, copayerId } = params;
    const { chain, network } = getSecretChainNetwork(params.chain, params.network);
    if (!params.secrets || typeof params.secrets !== 'object' || Array.isArray(params.secrets)) {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid BWS join secrets provided');
    }
    const storage = WalletService.getStorage();
    const session = await storage.fetchTssKeyGenSession({ id });

    if (!session) {
      throw Errors.TSS_SESSION_NOT_FOUND;
    }

    if (session.participants.indexOf(copayerId) !== 0) {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Only the session creator can store the BWS join secret');
    }

    // Only store secrets keyed by partyId for the other parties (1..n-1)
    const secrets: { [partyId: number]: string } = {};
    for (const [party, secret] of Object.entries(params.secrets)) {
      const partyId = /^\d+$/.test(party) ? parseInt(party) : session.participants.indexOf(party);
      if (!(partyId > 0 && partyId < session.n) || typeof secret !== 'string' || !secret) {
        throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid BWS join secret for party ' + party);
      }
      if (secrets[partyId]) {
        // Malformed secrets objects may be keyed by both partyId (number) and copayerId (string).
        // While this technically won't break anything (only 1 secret will be stored), it indicates
        // a malformation which could signal a broader issue with the client.
        throw Errors.TSS_GENERIC_ERROR.withMessage('Multiple BWS join secret for party ' + party);
      }
      secrets[partyId] = secret;
    }

    if (Object.keys(secrets).length !== session.n - 1) {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Missing BWS join secrets for some parties');
    }

    const result = await storage.storeTssKeyBwsJoinSecrets({ id, chain, network, secrets });
    if (!result.result.ok) {
      logger.error('Failed to store TSS key generation BWS join secrets %o %o', id, result);
      throw Errors.TSS_GENERIC_ERROR.withMessage('Failed to store TSS key generation BWS join secrets');
    }
  }

  /**
   * Get the BWS join secret for the TSS keygen session.
   * If chain & network are given, returns the requesting party's encrypted secret for that chain & network.
   * Otherwise, returns the legacy (< v1.3) unencrypted secret.
   */
  async getBwsJoinSecret(params: {
    /** Session ID */
    id: string;
    /** Blockchain (e.g., 'btc', 'eth'). Omitted by legacy clients */
    chain?: string;
    /** Network (e.g., 'livenet', 'testnet'). Omitted by legacy clients */
    network?: string;
    /** Copayer ID of the requesting party */
    copayerId: string;
  }): Promise<string> {
    const { id, copayerId } = params;
    const storage = WalletService.getStorage();
    const session = await storage.fetchTssKeyGenSession({ id });
    if (!session) {
      throw Errors.TSS_SESSION_NOT_FOUND;
    }
    const partyId = session.participants.indexOf(copayerId);
    if (partyId === -1) {
      throw Errors.TSS_NON_PARTICIPANT;
    }

    if (params.chain == null && params.network == null) {
      // Legacy clients don't send chain & network
      if (!session.bwsJoinSecret) {
        throw Errors.TSS_BWS_JOIN_SECRET_NOT_FOUND;
      }
      return session.bwsJoinSecret;
    }

    // Note: sessions < v1.3 can have chain-specific secrets too (i.e. wallets created with an existing TSS key)
    const { chain, network } = getSecretChainNetwork(params.chain, params.network);
    const secret = session.bwsJoinSecrets?.[`${chain}:${network}`]?.[partyId];
    if (typeof secret !== 'string') {
      throw Errors.TSS_BWS_JOIN_SECRET_NOT_FOUND;
    }
    return secret;
  }
};

/** Validate and normalize the chain & network used to key the BWS join secrets */
function getSecretChainNetwork(chain: string, network: string) {
  chain = typeof chain === 'string' ? chain.toLowerCase() : chain;
  if (!Utils.checkValueInCollection(chain, Constants.CHAINS)) {
    throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid chain provided');
  }
  network = typeof network === 'string' ? Utils.getNetworkName(chain, Utils.getGenericName(network.toLowerCase())) : network;
  if (!Utils.checkValueInCollection(network, Constants.NETWORKS[chain])) {
    throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid network provided');
  }
  return { chain, network };
}

export const TssKeyGen = new TssKeyGenClass();

class TssSignClass {
  static TSS_SIGGEN_MESSAGE_TYPE = 'TssSigMessage' as const;

  /**
   * Check if a copayer is a participant in a TSS signature session and return the session.
   * Throws an error if the copayer is not a participant or if the session does not exist.
   */
  async getSessionForCopayer(params: {
    /** Session ID */
    id: string;
    walletId: string;
    /** Copayer ID of the requesting party */
    copayerId: string;
  }): Promise<TssSigGenModel> {
    const { id, walletId, copayerId } = params;
    const storage = WalletService.getStorage();
    const session = await storage.fetchTssSigSession({ walletId, id });
    if (!session) {
      throw Errors.TSS_SESSION_NOT_FOUND;
    }

    const party = session.participants.find(p => p.copayerId === copayerId);
    if (!party) {
      throw Errors.TSS_NON_PARTICIPANT;
    }

    return session;
  }


  /**
   * Get messages for a given party in a TSS signature session.
   * Only returns messages if all other parties have sent their messages for the round.
   */
  async getMessagesForParty(params: {
    /** Session ID */
    session: TssSigGenModel;
    /** Round number */
    round: number;
    /** Copayer ID of the requesting party */
    copayerId: string;
    /** Maximum time (in seconds) to wait for a complete round */
    maxWaitTimeSec?: number;
    /** Abort signal to cancel waiting for a complete round */
    abortSignal?: AbortSignal;
  }): Promise<{ messages?: ITssSigMessageObject[]; signature?: ITssSigMessageObject['signature']; participants?: string[] }> {
    const { round, copayerId, abortSignal } = params;
    let { session } = params;
    const maxWaitTime = getBoundedWaitTime(params.maxWaitTimeSec);

    if (!session.rounds[round]) {
      return {};
    }

    const party = session.participants.find(p => p.copayerId === copayerId);
    if (!party) {
      throw Errors.TSS_NON_PARTICIPANT;
    }

    const isRoundComplete = (session) => {
      const otherPartyMsgs = session.rounds[round].filter(m => m.fromPartyId != party.partyId);
      return otherPartyMsgs.length === session.m - 1;
    };

    if (!isRoundComplete(session)) {
      const storage = WalletService.getStorage();
      const { walletId } = session;
      session = await listenForSessionComplete<TssSigGenModel>({
        messageType: TssSignClass.TSS_SIGGEN_MESSAGE_TYPE,
        session,
        walletId,
        isComplete: isRoundComplete,
        fetchSession: ({ id }) => storage.fetchTssSigSession({ walletId, id }),
        maxWaitTime,
        abortSignal
      });
    }

    const otherPartyMsgs = session.rounds[round].filter(m => m.fromPartyId != party.partyId);
    const participants = otherPartyMsgs.map(m => {
      const p = session.participants.find(p => p.partyId === m.fromPartyId);
      return p?.copayerId;
    }).filter(Boolean) as string[];

    if (!isRoundComplete(session)) {
      return { participants };
    }

    const messages = otherPartyMsgs.map(m => m.messages);
    for (const m of messages) {
      m.p2pMessages = m.p2pMessages.filter(m => m.to == party.partyId);
    }
    return { messages, signature: session.signature, participants };
  }

  /**
   * Process a TSS signature message. This will create a new session if none exists and the message is for round 0.
   */
  async processMessage(params: {
    /** Session ID */
    id: string;
    walletId: string;
    /** Submitted message to send to others */
    message: ITssSigMessageObject;
    /** Number of signers (only required for the initial message from party 0) */
    m?: string | number;
    /** Copayer ID of the sender */
    copayerId: string;
    /** TSS sig generation version */
    version: number;
    /** Time limit for the session in minutes, after which the session expires. Only applies on session initialization */
    timeLimit?: number;
  }) {
    const { id, walletId, message, m, copayerId, timeLimit } = params;
    if (!id || typeof id !== 'string') {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid id provided: ' + id);
    }
    if (!walletId || typeof walletId !== 'string') {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid walletId provided: ' + walletId);
    }
    if (typeof copayerId !== 'string') {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid copayerId provided: ' + copayerId);
    }

    // version was not given by client until 1.1, so fallback to 1.0
    const version = Number(params.version ?? 1.0);
    if (!Number.isFinite(version)) {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid version provided: ' + params.version);
    }
    if (version < Constants.TSS_SIGGEN_SCHEME_VERSION_MIN) {
      throw Errors.UPGRADE_NEEDED;
    }
    if (version > Constants.TSS_SIGGEN_SCHEME_VERSION_MAX) {
      throw Errors.UPGRADE_NEEDED.withMessage('TSS version too new: ' + version);
    }

    const storage = WalletService.getStorage();
    const session = await storage.fetchTssSigSession({ walletId, id });

    if (session) {
      if (session.isExpired()) {
        throw Errors.TSS_SESSION_EXPIRED;
      }
      // 1-of-N sessions won't have messages for other recipients
      if (session.m > 1 && !this._isValidBroadcastMessage({ message }) && !this._isValidP2pMessage({ message })) {
        throw Errors.TSS_INVALID_MESSAGE.withMessage('Invalid message provided');
      }

      if (session.schemeVersion != version) {
        throw Errors.TSS_MISMATCH_VERSION.withMessage(`TSS version (${version}) does not match session version (${session.schemeVersion})`);
      }
  
      // The auth middleware checks the copayer's party too, but not if the session was created after it ran
      const party = session.participants.find(p => p.copayerId === copayerId);
      if (party && party.partyId !== message.partyId) {
        throw Errors.NOT_AUTHORIZED.withMessage('Copayer not found in session');
      }
      let newParticipant: { partyId: number; copayerId: string };
      if (!party) {
        if (session.participants.some(p => p.partyId === message.partyId)) {
          throw Errors.TSS_NON_PARTICIPANT.withMessage('Incorrect copayerId for this partyId');
        }
        if (session.participants.length >= session.m) {
          throw Errors.TSS_MAX_PARTICIPANTS_REACHED;
        }
        newParticipant = { partyId: message.partyId, copayerId };
      }

      // A new participant is stored in the same write as its message, so a join either completes or leaves no trace
      const result = await this._pushMessage({ session, message, storage, newParticipant });
      if (!result) {
        // The session changed since we fetched it (version conflict): check the message against its new state.
        // Any other failure of the message state results in a throw (e.g. same-message race condition, round already done, etc.)
        return this.processMessage(params);
      }
    } else if (message.round === 0) {
      if (!this._isValidBroadcastMessage({ message })) {
        throw Errors.TSS_INVALID_MESSAGE.withMessage('Invalid broadcast message provided');
      }  
      try {
        await this._initSession({ id, walletId, message, m, storage, copayerId, version, timeLimit });
      } catch (e) {
        if (isDuplicateKeyError(e)) {
          // Another signer created the session between our fetch and insert, so join it instead
          return this.processMessage(params);
        }
        throw e;
      }
    } else {
      throw Errors.TSS_SESSION_NOT_FOUND;
    }
  }

  /** Checks if a broadcast message is in a valid format */
  private _isValidBroadcastMessage(params: { message: ITssSigMessageObject }): boolean {
    const { message } = params;
    return typeof message?.broadcastMessages?.[0]?.from === 'number' &&
      typeof message?.broadcastMessages?.[0]?.payload?.message === 'string' &&
      typeof message?.broadcastMessages?.[0]?.payload?.signature === 'string';
  }

  /** Checks if a P2P message is in a valid format */
  private _isValidP2pMessage(params: { message: ITssSigMessageObject }): boolean {
    const { message } = params;
    return typeof message?.p2pMessages?.[0]?.from === 'number' &&
      typeof message?.p2pMessages?.[0]?.to === 'number' &&
      typeof message?.p2pMessages?.[0]?.payload?.encryptedMessage === 'string' &&
      typeof message?.p2pMessages?.[0]?.payload?.signature === 'string';
  }

  /**
   * Initialize a new TSS signature session. This is only called when the first round 0 message is received.
   */
  private async _initSession(params: {
    /** Session ID */
    id: string;
    /** Wallet of party 0, which owns the session */
    walletId: string;
    /** Initial broadcast message by party 0 */
    message: ITssSigMessageObject;
    /** Number of signers */
    m: number | string;
    /** BWS storage instance */
    storage: Storage;
    /** Party 0's copayer ID */
    copayerId: string;
    /** TSS sig generation version given by client to ensure compatibility with others */
    version: number;
    /** Time limit for the session in minutes, after which the session expires. Only applies on session initialization */
    timeLimit?: number;
  }): Promise<void> {
    const { id, walletId, message, storage, copayerId, version, timeLimit } = params;
    const m = parseInt(params.m as string);
    if (!m || m < 1) {
      throw Errors.TSS_GENERIC_ERROR.withMessage('Invalid m provided: ' + m);
    }
    const doc = TssSigGenModel.create({
      id,
      walletId,
      message,
      m,
      copayerId,
      version,
      timeLimit
    });
    const result = await storage.storeTssSigSession({ doc });
    if (!result.result.ok) {
      logger.error('Failed to store a new TSS sig generation session %o %o', id, result);
      throw Errors.TSS_GENERIC_ERROR.withMessage('Failed to store TSS sig generation session');
    }
  }

  /**
   * Push a TSS signature message to the session.
   */
  private async _pushMessage(params: {
    /** TSS sig generation session fetched from BWS storage */
    session: TssSigGenModel;
    /** TSS signature message to be pushed */
    message: ITssSigMessageObject;
    /** BWS storage instance */
    storage: Storage;
    /** The sender, if this message makes it a participant in the session */
    newParticipant?: { partyId: number; copayerId: string };
  }): Promise<boolean> {
    const { session, message, storage, newParticipant } = params;
    const { id, walletId } = session;
    const { round } = message;

    const currentRound = session.getCurrentRound();
    if (round < currentRound) {
      throw Errors.TSS_ROUND_ALREADY_DONE;
    } else if (round > currentRound) {
      throw Errors.TSS_ROUND_TOO_EARLY;
    }

    const existing = (session.rounds[currentRound] || []).find(m => m.fromPartyId === message.partyId);
    if (existing) {
      throw Errors.TSS_ROUND_MESSAGE_EXISTS;
    }

    const messageBroker = WalletService.getMessageBroker();

    try {
      const result = await storage.storeTssSigMessage({ walletId, id, message, __v: session.__v, newParticipant });
      if (!result.result.ok) {
        logger.error('Failed to store TSS key generation message %o %o %o', id, result, message);
        throw Errors.TSS_GENERIC_ERROR.withMessage('Failed to store TSS key generation message');
      }
      messageBroker.send({ type: TssSignClass.TSS_SIGGEN_MESSAGE_TYPE, id, walletId } as INotification);
      return true;
    } catch (e) {
      if (e?.message?.startsWith('MONGO_DOC_OUTDATED')) {
        return false;
      } else if (e?.message?.startsWith('MONGO_DOC_NOT_FOUND')) {
        throw Errors.TSS_SESSION_NOT_FOUND;
      }
      throw e;
    }
  }

  /**
   * Stores the signature to the session
  */
  async storeSignature(params: {
    /** Session ID */
    id: string;
    /** Wallet of the sender, which the session must belong to */
    walletId: string;
    /** Signature to store */
    signature: ITssSigMessageObject['signature'];
    /** Copayer ID of the sender */
    copayerId: string;
  }): Promise<void> {
    const { id, walletId, signature, copayerId } = params;
    if (!signature) {
      throw Errors.TSS_NO_FINAL_SIGNATURE;
    }
    if (!checkRequired(signature, ['r', 's', 'v', 'pubKey'])) {
      throw Errors.TSS_INVALID_FINAL_SIGNATURE;
    }
    const storage = WalletService.getStorage();
    const session = await storage.fetchTssSigSession({ walletId, id });

    if (!session) {
      throw Errors.TSS_SESSION_NOT_FOUND;
    }
    const party = session.participants.find(p => p.copayerId === copayerId);
    if (!party) {
      throw Errors.TSS_NON_PARTICIPANT;
    }

    const verifySig = (sig1, sig2) => {
      return sig1.r === sig2.r &&
        sig1.s === sig2.s &&
        sig1.v === sig2.v &&
        sig1.pubKey === sig2.pubKey;
    };

    if (!session.signature) {
      const result = await storage.storeTssSignature({ walletId, id, signature: {
        r: signature.r,
        s: signature.s,
        v: signature.v,
        pubKey: signature.pubKey,
      } });
      if (!result.result.ok) {
        logger.error('Failed to store TSS signature %o %o', id, result);
        throw Errors.TSS_GENERIC_ERROR.withMessage('Failed to store TSS signature');
      }
      if (result.modifiedCount === 0) {
        const updatedSesh = await storage.fetchTssSigSession({ walletId, id });
        if (!updatedSesh.signature) {
          throw Errors.TSS_FINAL_SIGNATURE_MISMATCH.withMessage('Unable to fetch stored TSS signature');
        }
        if (updatedSesh?.signature && !verifySig(updatedSesh.signature, signature)) {
          throw Errors.TSS_FINAL_SIGNATURE_MISMATCH;
        }
      }
    } else if (!verifySig(session.signature, signature)) {
      throw Errors.TSS_FINAL_SIGNATURE_MISMATCH;
    }
  }
};

export const TssSign = new TssSignClass();