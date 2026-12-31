import typia from 'typia';
import { ClientError } from '../errors/clienterror';
import { type ParseResult, dropNulls, parser, pruneCopy, toClientError, withOverrides } from './helpers';
import type {
  EstimateGasOpts,
  EstimatePriorityFeeOpts,
  FeeLevelsV1Query,
  GetFeeLevelsOpts,
  GetNonceOpts,
  MultisigContractInfoOpts,
  MultisigInstantiationInfoOpts,
  NonceRequest,
  PriorityFeeQuery,
  TokenAllowanceOpts,
  TokenContractInfoOpts
} from '../../types/blockchain';

/** Validates the query of `GET /v1/feelevels/`. */
export const parseFeeLevelsV1Query = parser(typia.createValidate<FeeLevelsV1Query>(), ({ network }): GetFeeLevelsOpts =>
  network ? { network } : {}
);

/** Validates the query of `GET /v2/feelevels/`. */
export const parseFeeLevelsQuery = parser(typia.createValidate<GetFeeLevelsOpts>(), query => {
  const opts: GetFeeLevelsOpts = {};
  if (query.coin) opts.coin = query.coin;
  if (query.chain || query.coin) opts.chain = query.chain || query.coin;
  if (query.network) opts.network = query.network;
  if (query.txType) opts.txType = query.txType;
  return opts;
});

const validatePriorityFeeQuery = typia.createValidate<PriorityFeeQuery>();
const missingPriorityFeeParams = () => new ClientError('Missing required query parameter(s)');
const invalidPercentile = () => new ClientError('percentile must be a number between 0 and 100');

/**
 * Validates the query of `GET /v1/priorityFee`. A missing or empty chain or network, and a bad
 * percentile, keep the errors the API returned before.
 */
export function parsePriorityFeeQuery(input: unknown): ParseResult<EstimatePriorityFeeOpts> {
  const result = validatePriorityFeeQuery(input);
  if (!result.success) {
    const { path, value } = result.errors[0];
    if (path === '$input.percentile') return { success: false, error: invalidPercentile() };
    if ((path === '$input.chain' || path === '$input.network') && (value === undefined || value === '')) {
      return { success: false, error: missingPriorityFeeParams() };
    }
    return { success: false, error: toClientError(result) };
  }

  const { chain, network, percentile: rawPercentile } = result.data;
  const percentile = rawPercentile ? Number(rawPercentile) : undefined;
  if (percentile !== undefined && (isNaN(percentile) || percentile < 0 || percentile > 100)) {
    return { success: false, error: invalidPercentile() };
  }
  return { success: true, data: { chain, network, percentile } };
}

/** Keep nulls and the explorer's call data, including multisend parameters. */
export const parseEstimateGas = parser(
  typia.createValidate<EstimateGasOpts>(),
  pruneCopy(typia.misc.createPrune<EstimateGasOpts>())
);

export const parseMultisigInstantiationInfo = parser(
  typia.createValidate<MultisigInstantiationInfoOpts>(),
  pruneCopy(typia.misc.createPrune<MultisigInstantiationInfoOpts>()),
  dropNulls
);

export const parseMultisigContractInfo = parser(
  typia.createValidate<MultisigContractInfoOpts>(),
  pruneCopy(typia.misc.createPrune<MultisigContractInfoOpts>()),
  dropNulls
);

export const parseTokenContractInfo = parser(
  typia.createValidate<TokenContractInfoOpts>(),
  pruneCopy(typia.misc.createPrune<TokenContractInfoOpts>()),
  dropNulls
);

const validateTokenAllowance = typia.createValidate<TokenAllowanceOpts>();

/**
 * Validates a token allowance lookup. Top-level null fields are removed. A missing field keeps the
 * error the API returned before.
 */
export function parseTokenAllowance(input: unknown): ParseResult<TokenAllowanceOpts> {
  const result = validateTokenAllowance(dropNulls(input));
  if (!result.success) {
    if (result.errors[0].value === undefined) {
      return { success: false, error: new ClientError('getTokenAllowance request missing arguments') };
    }
    return { success: false, error: toClientError(result) };
  }

  const { chain, network, tokenAddress, ownerAddress, spenderAddress } = result.data;
  return { success: true, data: { chain, network, tokenAddress, ownerAddress, spenderAddress } };
}

/** Validates the address and query of `GET /v1/nonce/:address`. */
const validateNonceRequest = parser(
  typia.createValidate<NonceRequest>(),
  ({ address, coin, chain, network }): GetNonceOpts => ({
    coin: coin || 'eth',
    chain,
    network: network || 'livenet',
    address
  })
);

export function parseNonceRequest(query: unknown, address: unknown) {
  return validateNonceRequest(withOverrides(query, { address }));
}
