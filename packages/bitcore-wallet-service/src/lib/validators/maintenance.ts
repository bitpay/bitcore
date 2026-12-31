import typia from 'typia';
import { Common } from '../common';
import { type ParseResult, dropNulls, invalid, missing, parser, validator } from './helpers';
import type {
  ClearWalletCacheOpts,
  EditTxNoteOpts,
  GetTxNotesOpts,
  StartScanBody,
  StartScanOpts,
  StatsOpts,
  TxNoteRef,
  TxNotesQuery
} from '../../types/maintenance';

const { Utils } = Common;

/** The highest index a public key can derive a child at. Higher indexes are hardened. */
const MAX_ADDRESS_INDEX = 2 ** 31 - 1;

/**
 * How far past startIdx a scan that finds no activity derives. scan starts with a power scan that
 * moves 1000 indexes per address and stops after 3 inactive addresses, so the last address it
 * derives is at startIdx + 2999. The later, smaller steps stay below that. Each active address
 * restarts the count of 3, so a scan that finds activity derives further.
 */
const POWER_SCAN_REACH = 3 * 1000 - 1;

/**
 * The highest startIdx that leaves room for the power scan's first 3 inactive addresses below
 * MAX_ADDRESS_INDEX. A higher index is refused because a scan from it fails even on a wallet with no
 * activity. A scan from an accepted index that finds activity can still reach past
 * MAX_ADDRESS_INDEX; scan then fails with the derivation error.
 */
export const MAX_SCAN_START_INDEX = MAX_ADDRESS_INDEX - POWER_SCAN_REACH;

const validateStartScan = validator(typia.createValidate<StartScanBody>(), dropNulls);

/**
 * Validates a `POST /v1/addresses/scan/` body, including the startIdx range for both of its forms.
 * A missing body starts a default scan. Top-level null fields are removed.
 */
export function parseStartScan(input: unknown, isSupportStaff = false): ParseResult<StartScanOpts> {
  const result = validateStartScan(input ?? {});
  if (!result.success) return result;

  const { includeCopayerBranches, startIdx } = result.data;
  const opts: StartScanOpts = {};
  if (includeCopayerBranches !== undefined) opts.includeCopayerBranches = includeCopayerBranches;
  if (startIdx !== undefined) {
    const index = Number(startIdx);
    if (index > MAX_SCAN_START_INDEX) return invalid('startIdx');
    if (isSupportStaff) opts.startIdx = index;
  }
  return { success: true, data: opts };
}

/** Omit empty filters so Stats uses its defaults. */
export const parseStatsQuery = parser(typia.createValidate<StatsOpts>(), query => {
  const opts: StatsOpts = {};
  if (query.network) opts.network = query.network;
  if (query.coin) opts.coin = query.coin;
  if (query.from) opts.from = query.from;
  if (query.to) opts.to = query.to;
  return opts;
});

/** Validates the txid of `GET /v1/txnotes/:txid`. */
export const parseTxNoteRef = parser(typia.createValidate<TxNoteRef>(), ({ txid }) => ({ txid }));

const validateEditTxNote = parser(typia.createValidate<EditTxNoteOpts>(), ({ txid, body }) =>
  body === undefined ? { txid } : { txid, body }
);

/**
 * Validates the body of `PUT /v1/txnotes/:txid/` with the route's txid, which replaces any txid in
 * the body. A body that is not an object is refused before the txid is added: spreading an array
 * would leave no note body, which clears the note. It keeps the error the service returned for it
 * before. Nulls are kept: a null body clears the note.
 */
export function parseEditTxNote(body: unknown, txid: unknown): ParseResult<EditTxNoteOpts> {
  if (!Utils.isObject(body)) return missing('txid');
  return validateEditTxNote({ ...body, txid });
}

const validateTxNotesQuery = validator(typia.createValidate<TxNotesQuery>());

/** Parses the optional timestamp in seconds for `GET /v1/txnotes/`. */
export function parseTxNotesQuery(input: unknown): ParseResult<GetTxNotesOpts> {
  const result = validateTxNotesQuery(input);
  if (!result.success) return result;

  const { minTs: rawMinTs } = result.data;
  if (rawMinTs === undefined || rawMinTs.trim() === '') return { success: true, data: {} };

  // Preserve all finite numeric formats accepted by the original handler.
  const minTs = Number(rawMinTs);
  if (!Number.isFinite(minTs)) return invalid('minTs');
  return { success: true, data: { minTs } };
}

/** Validates the query of `POST /v1/clearcache/`. */
export const parseClearCacheQuery = parser(
  typia.createValidate<ClearWalletCacheOpts>(),
  ({ tokenAddress }): ClearWalletCacheOpts => tokenAddress ? { tokenAddress } : {}
);
