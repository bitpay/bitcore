import typia from 'typia';
import { Common } from '../common';
import { ClientError } from '../errors/clienterror';
import { type ParseResult, dropNulls, parser, pruneCopy, toClientError } from './helpers';
import type {
  GetNotificationsOpts,
  NotificationsQuery,
  PushNotificationsBrazeSubscribeOpts,
  PushNotificationsBrazeUnsubscribeOpts,
  PushNotificationsSubscribeOpts,
  PushNotificationsUnsubscribeOpts,
  TxConfirmationRef,
  TxConfirmationSubscribeOpts
} from '../../types/notifications';

const { Defaults } = Common;

/** Validates the query of `GET /v1/notifications/`. */
export const parseNotificationsQuery = parser(typia.createValidate<NotificationsQuery>(), query => {
  const timeSpan = query.timeSpan
    ? Math.min(+query.timeSpan, Defaults.MAX_NOTIFICATIONS_TIMESPAN)
    : Defaults.NOTIFICATIONS_TIMESPAN;
  const opts: GetNotificationsOpts = { minTs: Date.now() - timeSpan * 1000 };
  if (query.notificationId) opts.notificationId = query.notificationId;
  return opts;
});

/** Validates a device token subscription body. Top-level null fields are removed. */
export const parsePushNotificationsSubscribe = parser(
  typia.createValidate<PushNotificationsSubscribeOpts>(),
  pruneCopy(typia.misc.createPrune<PushNotificationsSubscribeOpts>()),
  dropNulls
);

/** Validates a Braze subscription body. Top-level null fields are removed. */
export const parsePushNotificationsBrazeSubscribe = parser(
  typia.createValidate<PushNotificationsBrazeSubscribeOpts>(),
  pruneCopy(typia.misc.createPrune<PushNotificationsBrazeSubscribeOpts>()),
  dropNulls
);

/** Validates the token of `DELETE /v2/pushnotifications/subscriptions/:token`. */
export const parsePushNotificationsUnsubscribe = parser(
  typia.createValidate<PushNotificationsUnsubscribeOpts>(),
  ({ token }) => ({ token })
);

/** Validates the user id of `DELETE /v3/pushnotifications/subscriptions/:externalUserId`. */
export const parsePushNotificationsBrazeUnsubscribe = parser(
  typia.createValidate<PushNotificationsBrazeUnsubscribeOpts>(),
  ({ externalUserId }) => ({ externalUserId })
);

const validateTxConfirmationSubscribe = typia.createValidate<TxConfirmationSubscribeOpts>();
const TXID_PATH = /^\$input\.txid(\[\d+\])?$/;
const MAX_TXIDS = Defaults.MAX_TX_CONFIRMATION_SUBS_PER_REQUEST;

/** An empty or oversized batch, found without reading its ids. */
function isBadBatchSize(body: unknown): boolean {
  if (!body || typeof body !== 'object' || !('txid' in body)) return false;
  const { txid } = body;
  return Array.isArray(txid) && (!txid.length || txid.length > MAX_TXIDS);
}

/**
 * Validates a tx confirmation subscription body. Top-level null fields are removed. A batch of the
 * wrong size and a malformed id keep the errors the API returned before. The size is checked
 * first, as it was, so an oversized batch is refused before Typia reads its ids.
 */
export function parseTxConfirmationSubscribe(input: unknown): ParseResult<TxConfirmationSubscribeOpts> {
  const body = dropNulls(input);
  if (isBadBatchSize(body)) {
    return { success: false, error: new ClientError(`Provide between 1 and ${MAX_TXIDS} transaction IDs.`) };
  }

  const result = validateTxConfirmationSubscribe(body);
  if (!result.success) {
    const { path, value } = result.errors[0];
    if (TXID_PATH.test(path) && value !== undefined) {
      return { success: false, error: new ClientError('Invalid transaction ID.') };
    }
    return { success: false, error: toClientError(result) };
  }

  const { txid, amount } = result.data;
  return { success: true, data: amount === undefined ? { txid } : { txid, amount } };
}

/** Validates the txid of `DELETE /v1/txconfirmations/:txid`. */
export const parseTxConfirmationRef = parser(
  typia.createValidate<TxConfirmationRef>(),
  ({ txid }) => ({ txid })
);
