import typia from 'typia';
import { ClientError } from '../errors/clienterror';
import { Errors } from '../errors/errordefinitions';
import { type ParseResult, dropNulls, missing, parser, pruneCopy, toClientError, withOverrides } from './helpers';
import type {
  CreateTxRequest,
  GetTxByHashOpts,
  GetTxHistoryOpts,
  NumberFormatQuery,
  PrepareTxOpts,
  PublishTxOpts,
  RejectTxOpts,
  SignTxOpts,
  TxHistoryQuery,
  TxProposalRef
} from '../../types/transactions';

const validateCreateTx = typia.createValidate<CreateTxRequest>();
// The service changes nested outputs during fee estimation and send-max processing.
const createTxOptions = pruneCopy(typia.misc.createPrune<CreateTxRequest>());
const OUTPUT_SCRIPT_PATH = /^\$input\.outputs\[\d+\]\.script$/;

/**
 * Validates a create-proposal body, including which outputs may omit a destination or an amount.
 * Optional fields may be null and are passed through as given: the service stores some nulls, and
 * its `isNaN` checks tell a null fee from an absent one. A missing or empty outputs list and a
 * non-string script keep the errors the API returned before.
 */
export function parseCreateTx(input: unknown): ParseResult<CreateTxRequest> {
  const result = validateCreateTx(input);
  if (!result.success) {
    const { path } = result.errors[0];
    if (path === '$input.outputs') return { success: false, error: new ClientError('No outputs were specified') };
    if (OUTPUT_SCRIPT_PATH.test(path)) return { success: false, error: Errors.SCRIPT_TYPE };
    return { success: false, error: toClientError(result) };
  }

  const { outputs, sendMax } = result.data;
  for (const [i, output] of outputs.entries()) {
    // The chain checks a script output's contents, and sendMax fills in the amount later.
    if (output.toAddress == null && !output.script) return missing(`outputs[${i}].toAddress`);
    if (output.amount == null && !sendMax) return missing(`outputs[${i}].amount`);
  }
  return { success: true, data: createTxOptions(result.data) };
}

const validateNumberFormatQuery = typia.createValidate<NumberFormatQuery>();

/**
 * Validates the numberFormat query parameter. An unsupported or repeated value keeps the
 * INVALID_NUMBER_FORMAT error, which lists the supported formats.
 */
export function parseNumberFormatQuery(input: unknown): ParseResult<NumberFormatQuery> {
  const result = validateNumberFormatQuery(input);
  if (!result.success) {
    if (result.errors[0].path === '$input.numberFormat') return { success: false, error: Errors.INVALID_NUMBER_FORMAT };
    return { success: false, error: toClientError(result) };
  }

  return { success: true, data: { numberFormat: result.data.numberFormat } };
}

/** Validates the proposal id of a route that takes nothing else. */
export const parseTxProposalRef = parser(typia.createValidate<TxProposalRef>(), ({ txProposalId }) => ({ txProposalId }));

/** Validates a sign-proposal body. Top-level null fields are removed. */
export const parseSignTx = parser(
  typia.createValidate<SignTxOpts>(),
  pruneCopy(typia.misc.createPrune<SignTxOpts>()),
  dropNulls
);

/** Validates a prepare-proposal request. */
export const parsePrepareTx = parser(
  typia.createValidate<PrepareTxOpts>(),
  pruneCopy(typia.misc.createPrune<PrepareTxOpts>())
);

/** Validates a publish-proposal body. Top-level null fields are removed. */
export const parsePublishTx = parser(
  typia.createValidate<PublishTxOpts>(),
  pruneCopy(typia.misc.createPrune<PublishTxOpts>()),
  dropNulls
);

/** Validates a reject-proposal body. */
const validateRejectTx = parser(
  typia.createValidate<RejectTxOpts>(),
  pruneCopy(typia.misc.createPrune<RejectTxOpts>())
);

export function parseRejectTx(body: unknown, txProposalId: unknown) {
  return validateRejectTx(withOverrides(body, { txProposalId }));
}

/** Validates the txid of `GET /v1/txproposalsbyhash/:id/`. */
export const parseGetTxByHash = parser(typia.createValidate<GetTxByHashOpts>(), ({ txid }) => ({ txid }));

/** Validates the query of `GET /v1/txhistory/`. */
export const parseTxHistoryQuery = parser(typia.createValidate<TxHistoryQuery>(), query => {
  const opts: GetTxHistoryOpts = {};
  if (query.skip) opts.skip = Number(query.skip);
  if (query.limit) opts.limit = Number(query.limit);
  if (query.reverse === '1') opts.reverse = true;
  if (query.tokenAddress) opts.tokenAddress = query.tokenAddress;
  if (query.multisigContractAddress) opts.multisigContractAddress = query.multisigContractAddress;
  if (query.includeExtendedInfo === '1') opts.includeExtendedInfo = true;
  return opts;
});

/** The URL and version take precedence over body fields. Validate the query first on newer routes. */
function withNumberFormat<T>(query: unknown, parse: (format: NumberFormatQuery) => ParseResult<T>): ParseResult<T> {
  const format = parseNumberFormatQuery(query);
  if (!format.success) return format;
  return parse(format.data);
}

export function parseCreateTxV2(body: unknown) {
  return parseCreateTx(withOverrides(body, { noCashAddr: true, txpVersion: 3 }));
}

export function parseCreateTxV3(body: unknown, query: unknown) {
  return withNumberFormat(query, format => parseCreateTx(withOverrides(body, { txpVersion: 3, ...format })));
}

export function parseSignTxV1(body: unknown, txProposalId: unknown) {
  return parseSignTx(withOverrides(body, { txProposalId, maxTxpVersion: 3 }));
}

export function parseSignTxV2(body: unknown, txProposalId: unknown, query: unknown) {
  return withNumberFormat(query, format =>
    parseSignTx(withOverrides(body, { txProposalId, maxTxpVersion: 3, supportBchSchnorr: true, ...format }))
  );
}

export function parsePrepareTxRequest(txProposalId: unknown, query: unknown) {
  return withNumberFormat(query, format => parsePrepareTx({ txProposalId, ...format }));
}

export function parsePublishTxV1(body: unknown, txProposalId: unknown) {
  return parsePublishTx(withOverrides(body, { txProposalId, noCashAddr: true }));
}

export function parsePublishTxV2(body: unknown, txProposalId: unknown, query: unknown) {
  return withNumberFormat(query, format => parsePublishTx(withOverrides(body, { txProposalId, ...format })));
}
