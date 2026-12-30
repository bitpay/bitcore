import typia from 'typia';
import { ClientError } from '../errors/clienterror';
import { Errors } from '../errors/errordefinitions';
import { type ParseResult, dropNulls, missing, parser, toClientError } from './helpers';
import type {
  CreateTxRequest,
  GetTxByHashOpts,
  NumberFormatQuery,
  PrepareTxOpts,
  PublishTxOpts,
  RejectTxOpts,
  SignTxOpts,
  TxHistoryQuery,
  TxProposalRef
} from '../../types/transactions';

const validateCreateTx = typia.createValidate<CreateTxRequest>();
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
  return result;
}

const validateNumberFormatQuery = typia.createValidate<NumberFormatQuery>();

/**
 * Validates the numberFormat query parameter. An unsupported or repeated value keeps the
 * INVALID_NUMBER_FORMAT error, which lists the supported formats.
 */
export function parseNumberFormatQuery(input: unknown): ParseResult<NumberFormatQuery> {
  const result = validateNumberFormatQuery(input);
  if (result.success) return result;
  if (result.errors[0].path === '$input.numberFormat') return { success: false, error: Errors.INVALID_NUMBER_FORMAT };
  return { success: false, error: toClientError(result) };
}

/** Validates the proposal id of a route that takes nothing else. */
export const parseTxProposalRef = parser(typia.createValidate<TxProposalRef>());

/** Validates a sign-proposal body. Top-level null fields are removed. */
export const parseSignTx = parser(typia.createValidate<SignTxOpts>(), dropNulls);

/** Validates a prepare-proposal request. */
export const parsePrepareTx = parser(typia.createValidate<PrepareTxOpts>());

/** Validates a publish-proposal body. Top-level null fields are removed. */
export const parsePublishTx = parser(typia.createValidate<PublishTxOpts>(), dropNulls);

/** Validates a reject-proposal body. */
export const parseRejectTx = parser(typia.createValidate<RejectTxOpts>());

/** Validates the txid of `GET /v1/txproposalsbyhash/:id/`. */
export const parseGetTxByHash = parser(typia.createValidate<GetTxByHashOpts>());

/** Validates the query of `GET /v1/txhistory/`. */
export const parseTxHistoryQuery = parser(typia.createValidate<TxHistoryQuery>());
