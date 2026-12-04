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

// MongoNetworkError in driver 3.x can retain the TLS message but lose its code.
// Log only fixed diagnoses: the original text can include a URI or certificate names.
const certificateDiagnostics: ReadonlyArray<[RegExp, string]> = [
  [/self[-_ ]signed[-_ ]cert/i, 'self-signed certificate'],
  [/unable to (?:verify (?:the )?first|get (?:local )?issuer) certificate|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT/i, 'untrusted certificate chain'],
  [/certificate has expired|CERT_HAS_EXPIRED/i, 'expired certificate'],
  [/does not match certificate's altnames|ERR_TLS_CERT_ALTNAME_INVALID/i, 'certificate hostname mismatch'],
  [/certificate is not yet valid|certificate verify failed|\bCERT_(?:NOT_YET_VALID|REVOKED|UNTRUSTED)\b/i, 'certificate verification failed']
];

function retryReason(err: ConnectionError): string | undefined {
  // Driver 3.x can wrap the underlying error in a server-selection timeout.
  const reason = err instanceof MongoTimeoutError ? (err.reason as { error?: ConnectionError })?.error : undefined;
  const cause = reason ?? err;
  if (transientCodes.has(cause.code)) return String(cause.code);
  if (!(cause instanceof MongoNetworkError || cause instanceof MongoTimeoutError)) return;
  const detail = `${cause.code ?? ''} ${cause.message}`;
  const diagnosis = certificateDiagnostics.find(([pattern]) => pattern.test(detail));
  if (diagnosis) return `TLS: ${diagnosis[1]}`;
  return cause instanceof MongoNetworkError ? 'MongoDB network error' : 'MongoDB connection timeout';
}

export function connectPriceAlertStorage(
  storage: Storage,
  mongoDb: { uri: string; dbname: string },
  done: (err?: Error) => void
): void {
  let delayMs = 1000;
  const connect = () => {
    storage.connectDb({ mongoDb }, (err: ConnectionError) => {
      if (err) return failed(err, 'connect');
      PriceAlertStorage.createIndexes(storage.db).then(() => done(), err => failed(err, 'createIndexes'));
    });
  };
  const failed = (err: ConnectionError, operation: 'connect' | 'createIndexes') => {
    const reason = operation === 'createIndexes' && err.code === 64 && err.errInfo?.wtimeout === true
      ? 'index write concern timeout'
      : retryReason(err);
    if (!reason) return done(err);
    logger.warn('Price alert worker waiting for MongoDB (%s). Retrying in %d ms', reason, delayMs);
    setTimeout(connect, delayMs);
    delayMs = Math.min(delayMs * 2, 60_000);
  };
  connect();
}
