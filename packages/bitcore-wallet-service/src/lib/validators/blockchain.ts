import typia from 'typia';
import { ClientError } from '../errors/clienterror';
import { type ParseResult, dropNulls, parser, toClientError } from './helpers';
import type {
  EstimateGasOpts,
  FeeLevelsQuery,
  FeeLevelsV1Query,
  MultisigContractInfoOpts,
  MultisigInstantiationInfoOpts,
  NonceRequest,
  PriorityFeeQuery,
  TokenAllowanceOpts,
  TokenContractInfoOpts
} from '../../types/blockchain';

/** Validates the query of `GET /v1/feelevels/`. */
export const parseFeeLevelsV1Query = parser(typia.createValidate<FeeLevelsV1Query>());

/** Validates the query of `GET /v2/feelevels/`. */
export const parseFeeLevelsQuery = parser(typia.createValidate<FeeLevelsQuery>());

const validatePriorityFeeQuery = typia.createValidate<PriorityFeeQuery>();
const missingPriorityFeeParams = () => new ClientError('Missing required query parameter(s)');
const invalidPercentile = () => new ClientError('percentile must be a number between 0 and 100');

/**
 * Validates the query of `GET /v1/priorityFee`. A missing or empty chain or network, and a bad
 * percentile, keep the errors the API returned before.
 */
export function parsePriorityFeeQuery(input: unknown): ParseResult<PriorityFeeQuery> {
  const result = validatePriorityFeeQuery(input);
  if (!result.success) {
    const { path, value } = result.errors[0];
    if (path === '$input.percentile') return { success: false, error: invalidPercentile() };
    if ((path === '$input.chain' || path === '$input.network') && (value === undefined || value === '')) {
      return { success: false, error: missingPriorityFeeParams() };
    }
    return { success: false, error: toClientError(result) };
  }

  const { percentile } = result.data;
  if (percentile) {
    const value = Number(percentile);
    if (isNaN(value) || value < 0 || value > 100) return { success: false, error: invalidPercentile() };
  }
  return result;
}

/** Validates a gas estimate body. It is forwarded to bitcore-node as given, nulls included. */
export const parseEstimateGas = parser(typia.createValidate<EstimateGasOpts>());

/** Validates a multisig contract instantiation lookup. Top-level null fields are removed. */
export const parseMultisigInstantiationInfo = parser(typia.createValidate<MultisigInstantiationInfoOpts>(), dropNulls);

/** Validates a multisig contract info lookup. Top-level null fields are removed. */
export const parseMultisigContractInfo = parser(typia.createValidate<MultisigContractInfoOpts>(), dropNulls);

/** Validates a token contract info lookup. Top-level null fields are removed. */
export const parseTokenContractInfo = parser(typia.createValidate<TokenContractInfoOpts>(), dropNulls);

const validateTokenAllowance = typia.createValidate<TokenAllowanceOpts>();

/**
 * Validates a token allowance lookup. Top-level null fields are removed. A missing field keeps the
 * error the API returned before.
 */
export function parseTokenAllowance(input: unknown): ParseResult<TokenAllowanceOpts> {
  const result = validateTokenAllowance(dropNulls(input));
  if (result.success) return result;
  if (result.errors[0].value === undefined) {
    return { success: false, error: new ClientError('getTokenAllowance request missing arguments') };
  }
  return { success: false, error: toClientError(result) };
}

/** Validates the address and query of `GET /v1/nonce/:address`. */
export const parseNonceRequest = parser(typia.createValidate<NonceRequest>());
