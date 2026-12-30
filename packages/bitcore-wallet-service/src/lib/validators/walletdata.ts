import typia from 'typia';
import { ClientError } from '../errors/clienterror';
import { type ParseResult, dropNulls, parser } from './helpers';
import type {
  AddressesQuery,
  BalanceAtTimeRequest,
  BalanceQuery,
  BroadcastRawTxOpts,
  CreateAddressOpts,
  SendMaxInfoQuery,
  TxCoinsQuery,
  UtxosQuery
} from '../../types/walletdata';

const validateCreateAddress = typia.createValidate<CreateAddressOpts>();

/** Validates a create-address body. Top-level null fields are removed. */
export const parseCreateAddress = parser(validateCreateAddress, dropNulls);

/**
 * Validates a `POST /v3/addresses/` body, which always asks for legacy BCH addresses: noCashAddr is
 * set to true whatever the client sent. Top-level null fields are removed. A body that is not an
 * object is validated as given, so it fails as it does on v4.
 */
export const parseLegacyCreateAddress = parser(validateCreateAddress, input => {
  const body = dropNulls(input);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  return { ...body, noCashAddr: true };
});

/** Validates the query of `GET /v2/addresses/`. */
export const parseAddressesQuery = parser(typia.createValidate<AddressesQuery>());

const validateBalanceQuery = parser(typia.createValidate<BalanceQuery>());

/** Validates the query of `GET /v1/balance/`. A coin keeps the error the API returned before. */
export function parseBalanceQuery(input: unknown): ParseResult<BalanceQuery> {
  const result = validateBalanceQuery(input);
  if (result.success && result.data.coin) {
    return { success: false, error: new ClientError('coin is not longer supported in getBalance') };
  }
  return result;
}

/** Validates the time and query of `GET /v1/balance/:time/`. */
export const parseBalanceAtTimeRequest = parser(typia.createValidate<BalanceAtTimeRequest>());

/** Validates the query of `GET /v1/sendmaxinfo/`. */
export const parseSendMaxInfoQuery = parser(typia.createValidate<SendMaxInfoQuery>());

const validateUtxosQuery = parser(typia.createValidate<UtxosQuery>());

/** Validates the query of `GET /v1/utxos/`. More than one address keeps the error the API returned before. */
export function parseUtxosQuery(input: unknown): ParseResult<UtxosQuery> {
  const result = validateUtxosQuery(input);
  if (result.success && result.data.addresses?.includes(',')) {
    return { success: false, error: new ClientError('Addresses option only support 1 address') };
  }
  return result;
}

/** Validates the query of `GET /v1/txcoins/`. */
export const parseTxCoinsQuery = parser(typia.createValidate<TxCoinsQuery>());

/**
 * Validates a raw broadcast body. Nulls are kept: the service has always accepted a present but
 * null network as livenet.
 */
export const parseBroadcastRawTx = parser(typia.createValidate<BroadcastRawTxOpts>());
