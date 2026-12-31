import typia from 'typia';
import { Common } from '../common';
import { ClientError } from '../errors/clienterror';
import { type ParseResult, dropNulls, parser, pruneCopy, validator, withOverrides } from './helpers';
import type { GetAddressesOpts } from '../../types/server';
import type {
  AddressesQuery,
  BalanceAtTimeRequest,
  BalanceQuery,
  BroadcastRawTxOpts,
  CreateAddressOpts,
  GetBalanceAtTimeOpts,
  GetBalanceOpts,
  GetSendMaxInfoOpts,
  GetUtxosOpts,
  SendMaxInfoQuery,
  TxCoinsQuery,
  UtxosQuery
} from '../../types/walletdata';

const createAddressOptions = pruneCopy(typia.misc.createPrune<CreateAddressOpts>());
const validateCreateAddress = typia.createValidate<CreateAddressOpts>();

/** Validates a create-address body. Top-level null fields are removed. */
export const parseCreateAddress = parser(validateCreateAddress, createAddressOptions, dropNulls);

/**
 * Validates a `POST /v3/addresses/` body, which always asks for legacy BCH addresses: noCashAddr is
 * set to true whatever the client sent. Top-level null fields are removed. A body that is not an
 * object is validated as given, so it fails as it does on v4.
 */
export const parseLegacyCreateAddress = parser(validateCreateAddress, createAddressOptions, input => {
  const body = dropNulls(input);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  return { ...body, noCashAddr: true };
});

const validateAddressesQuery = typia.createValidate<AddressesQuery>();

function addressOptions(query: AddressesQuery, noChange = false): GetAddressesOpts {
  const opts: GetAddressesOpts = {
    reverse: query.reverse === '1',
    noChange: query.noChange === undefined ? noChange : Common.Utils.castToBool(query.noChange)
  };
  if (query.limit) opts.limit = Number(query.limit);
  if (query.skip) opts.skip = Number(query.skip);
  if (query.addresses) {
    opts.addresses = Array.isArray(query.addresses) ? query.addresses : query.addresses.split(',');
  }
  return opts;
}

/** v1 excludes change addresses by default. Both versions accept an explicit override. */
export const parseLegacyAddressesQuery = parser(validateAddressesQuery, query => addressOptions(query, true));
export const parseAddressesQuery = parser(validateAddressesQuery, addressOptions);

const validateBalanceQuery = validator(typia.createValidate<BalanceQuery>());

/** Validates the query of `GET /v1/balance/`. A coin keeps the error the API returned before. */
export function parseBalanceQuery(input: unknown): ParseResult<GetBalanceOpts> {
  const result = validateBalanceQuery(input);
  if (!result.success) return result;
  const query = result.data;
  if (query.coin) {
    return { success: false, error: new ClientError('coin is not longer supported in getBalance') };
  }
  const opts: GetBalanceOpts = {};
  if (query.twoStep === '1') opts.twoStep = true;
  if (query.tokenAddress) opts.tokenAddress = query.tokenAddress;
  if (query.multisigContractAddress) opts.multisigContractAddress = query.multisigContractAddress;
  return { success: true, data: opts };
}

/** Validates the time and query of `GET /v1/balance/:time/`. */
const validateBalanceAtTimeRequest = parser(
  typia.createValidate<BalanceAtTimeRequest>(),
  ({ time, tokenAddress }): GetBalanceAtTimeOpts => tokenAddress ? { time, tokenAddress } : { time }
);

export function parseBalanceAtTimeRequest(query: unknown, time: unknown) {
  return validateBalanceAtTimeRequest(withOverrides(query, { time }));
}

/** Validates the query of `GET /v1/sendmaxinfo/`. */
export const parseSendMaxInfoQuery = parser(typia.createValidate<SendMaxInfoQuery>(), query => {
  const opts: GetSendMaxInfoOpts = {};
  if (query.feePerKb) opts.feePerKb = Number(query.feePerKb);
  // Preserve the historical fallback to normal fees for names that convert to NaN.
  if (query.feeLevel) opts.feeLevel = Number(query.feeLevel);
  if (query.txType != null) opts.txType = Number(query.txType);
  if (query.excludeUnconfirmedUtxos === '1') opts.excludeUnconfirmedUtxos = true;
  if (query.returnInputs === '1') opts.returnInputs = true;
  return opts;
});

const validateUtxosQuery = validator(typia.createValidate<UtxosQuery>());

/** Validates the query of `GET /v1/utxos/`. More than one address keeps the error the API returned before. */
export function parseUtxosQuery(input: unknown): ParseResult<GetUtxosOpts> {
  const result = validateUtxosQuery(input);
  if (!result.success) return result;
  const { addresses } = result.data;
  if (addresses?.includes(',')) {
    return { success: false, error: new ClientError('Addresses option only support 1 address') };
  }
  return { success: true, data: addresses ? { addresses: [addresses] } : {} };
}

/** Validates the query of `GET /v1/txcoins/`. */
export const parseTxCoinsQuery = parser(typia.createValidate<TxCoinsQuery>(), ({ txId }) => ({ txId }));

/**
 * Validates a raw broadcast body. Nulls are kept: the service has always accepted a present but
 * null network as livenet.
 */
export const parseBroadcastRawTx = parser(
  typia.createValidate<BroadcastRawTxOpts>(),
  pruneCopy(typia.misc.createPrune<BroadcastRawTxOpts>()),
  // The old route spread the body into an object, so a missing body reports a missing rawTx.
  input => Common.Utils.isObject(input) ? input : {}
);
