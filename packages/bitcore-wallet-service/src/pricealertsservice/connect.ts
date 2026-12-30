import { MongoNetworkError, MongoTimeoutError } from 'mongodb';
import logger from '../lib/logger';
import { PriceAlertStorage } from '../lib/pricealerts/storage';
import type { Storage } from '../lib/storage';

type ConnectionError = Error & { code?: number | string; errInfo?: { wtimeout?: boolean } };

// Includes DNS/socket errors returned directly during SRV lookup, and Mongo
// shutdown/primary-change errors that can arrive during the initial handshake.
const transientCodes = new Set<number | string>([
  'EAI_AGAIN', 'ENOTFOUND', 'ETIMEOUT', 'ESERVFAIL', 'EREFUSED', // SRV/TXT resolver errors, including c-ares timeouts
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH',
  6, 7, 89, 91, 189, 9001, 10107, 11600, 11602, 13435, 13436
]);

function retryReason(err: ConnectionError): string | undefined {
  const wrapped = err instanceof MongoTimeoutError && (err.reason as { error?: ConnectionError })?.error;
  const cause = wrapped || err;
  if (cause.code === 64 && cause.errInfo?.wtimeout === true) return 'index write concern timeout';
  if (transientCodes.has(cause.code)) return String(cause.code);
  // Driver 3.x sometimes wraps TLS or auth failures as generic network errors.
  const detail = `${cause.code ?? ''} ${cause.message}`;
  if (typeof cause.code === 'number' || /certificate|CERT_|_CERT|ERR_TLS|ERR_SSL|authentication failed/i.test(detail)) return;
  if (/SSL routines:.*(alert protocol version|unsupported protocol|wrong version number)/i.test(detail)) return;
  if (cause instanceof MongoNetworkError) return 'MongoDB network error';
  if (cause instanceof MongoTimeoutError) return 'MongoDB connection timeout';
}

export function connectPriceAlertStorage(
  storage: Storage,
  mongoDb: { uri: string; dbname: string },
  done: (err?: Error) => void
): void {
  let delayMs = 1000;
  const connect = () => storage.connect({ mongoDb }, (err?: ConnectionError) => {
    if (!err) return done();
    const reason = retryReason(err);
    if (!reason) return done(err);
    logger.warn('Price alert worker waiting for MongoDB (%s). Retrying in %d ms', reason, delayMs);
    setTimeout(connect, delayMs);
    delayMs = Math.min(delayMs * 2, 60_000);
  }, PriceAlertStorage.createIndexes);
  connect();
}
