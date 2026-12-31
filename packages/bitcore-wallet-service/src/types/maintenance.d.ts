import type { NonEmptyString, UnsignedIntString } from './common';
import type { tags } from 'typia';

/**
 * Options for an address scan. The service runs the scan after replying, so these reach `scan`,
 * which adds its own fields.
 */
export interface StartScanOpts {
  /** Also scan the copayer branches of BIP45 wallets. The service ignores it for BIP44 wallets. */
  includeCopayerBranches?: boolean;
  /** Start deriving addresses at this index. The parser sets it only for support staff. */
  startIdx?: number;
}

/**
 * A `POST /v1/addresses/scan/` body, after the parser removes its top-level null fields, so a null
 * startIdx is absent. The parser drops startIdx unless the copayer is support staff, so other clients
 * may send any valid value.
 */
export interface StartScanBody {
  includeCopayerBranches?: boolean;
  /**
   * Support tools may send the index as digits, which the parser converts to a number. The parser
   * also caps both forms at MAX_SCAN_START_INDEX, which leaves room for a scan that finds no activity.
   */
  startIdx?: (number & tags.Type<'uint32'>) | UnsignedIntString;
}

/** Options for the `/v1/stats/` report. Stats defaults each field that is absent or empty. */
export interface StatsOpts {
  /** Defaults to livenet. */
  network?: string;
  /** Defaults to btc. */
  coin?: string;
  /** The first day of the report, in a format moment reads. Defaults to the start of the stats. */
  from?: string;
  /** The last day of the report, in a format moment reads. Defaults to today. */
  to?: string;
}

/**
 * Identifies the note of one transaction. Any id is accepted, as a note may be kept for a
 * transaction on any chain.
 */
export interface TxNoteRef {
  txid: NonEmptyString;
}

/**
 * The txid and body of `PUT /v1/txnotes/:txid/`. The txid comes from the route parameter, and the
 * parser refuses a request body that is not an object. Nulls are kept: a null body clears the note.
 */
export interface EditTxNoteOpts extends TxNoteRef {
  /** The note's contents, which clients encrypt. Clients leave it out to clear the note. */
  body?: string | null;
}

export interface GetTxNotesOpts {
  /** Return only notes edited at or after this time, in seconds. */
  minTs?: number;
}

/** The query of `GET /v1/txnotes/`. */
export interface TxNotesQuery {
  /** Blank values are ignored. Other strings must convert to a finite number of seconds. */
  minTs?: string;
}

export interface ClearWalletCacheOpts {
  /** Clear the cache of this token instead of the wallet's own. */
  tokenAddress?: string;
}
