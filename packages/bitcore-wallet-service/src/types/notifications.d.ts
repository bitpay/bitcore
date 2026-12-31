import type { NonEmptyString } from './common';
import type { tags } from 'typia';

/** A 64-digit hex transaction id. EVM ids carry a 0x prefix, in either case. */
export type TxConfirmationTxid = string & tags.Pattern<'^(0[xX])?[0-9a-fA-F]{64}$'>;

/**
 * A non-negative decimal written as digits. Clients compute the polling time span as their
 * interval plus one, and the interval may be fractional.
 */
type TimeSpanString = string & tags.Pattern<'^\\d+(\\.\\d+)?$'>;

/**
 * An amount as a string, kept as given so large base-unit amounts lose no precision: a decimal,
 * optionally in exponent form as JavaScript writes large numbers, or a 0x-prefixed hex number as
 * proposals report amounts with numberFormat=hex. The notification shows it as `+amount`, which
 * reads all of these. Hex takes no sign, because `+amount` reads a signed hex string as NaN.
 */
type AmountString = string & tags.Pattern<'^(-?\\d+(\\.\\d+)?([eE][+-]?\\d+)?|0[xX][0-9a-fA-F]+)$'>;

export interface GetNotificationsOpts {
  /** Return only notifications with a later id. */
  notificationId?: string;
  /** Return only notifications created after this time, in milliseconds. */
  minTs?: number;
}

/**
 * The query of `GET /v1/notifications/`. The parser caps timeSpan at MAX_NOTIFICATIONS_TIMESPAN and
 * uses NOTIFICATIONS_TIMESPAN when it is absent or empty.
 */
export interface NotificationsQuery {
  /** How far back to look, in seconds. */
  timeSpan?: TimeSpanString | '';
  notificationId?: string;
}

/**
 * A `POST /v1/pushnotifications/subscriptions/` body, after the parser removes its top-level null
 * fields. The service stores these fields on the subscription.
 */
export interface PushNotificationsSubscribeOpts {
  /** The device token. */
  token: NonEmptyString;
  /** The restricted_package_name sent to the push service with each notification. */
  packageName?: string;
  platform?: string;
  /** Only subscriptions with a walletId receive notifications. */
  walletId?: string;
}

/**
 * A `POST /v2/pushnotifications/subscriptions/` body, after the parser removes its top-level null
 * fields. Clients also send a device type, which the service ignores.
 */
export interface PushNotificationsBrazeSubscribeOpts {
  /** The Braze user id that notifications are sent to. */
  externalUserId: NonEmptyString;
  packageName?: string;
  platform?: string;
  /** Only subscriptions with a walletId receive notifications. */
  walletId?: string;
}

/** Identifies one of the copayer's device token subscriptions. */
export interface PushNotificationsUnsubscribeOpts {
  token: NonEmptyString;
}

/** Identifies one of the copayer's Braze subscriptions. */
export interface PushNotificationsBrazeUnsubscribeOpts {
  externalUserId: NonEmptyString;
}

/**
 * A `POST /v1/txconfirmations/` body, after the parser removes its top-level null fields. The parser
 * also limits a batch to between 1 and MAX_TX_CONFIRMATION_SUBS_PER_REQUEST ids. The service
 * subscribes each distinct id once.
 */
export interface TxConfirmationSubscribeOpts {
  txid: TxConfirmationTxid | TxConfirmationTxid[];
  /**
   * Stored on each subscription and shown in its confirmation notification. An empty string means
   * no amount, as it always has.
   */
  amount?: number | AmountString | '';
}

/**
 * Identifies one of the copayer's tx confirmation subscriptions. Any id is accepted, so a
 * subscription stored before ids were checked can still be removed.
 */
export interface TxConfirmationRef {
  txid: NonEmptyString;
}
