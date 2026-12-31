import type { NonEmptyString, QueryParam, UnsignedIntString } from './common';
import type { Wallet } from '../lib/model/wallet';
import type { tags } from 'typia';

/** A non-negative decimal written as digits, e.g. a fee rate a client computed with floating point. */
type UnsignedDecimalString = string & tags.Pattern<'^\\d+(\\.\\d+)?$'>;

/**
 * Options for a new address. `POST /v3/addresses/` sets `noCashAddr`. The service sets
 * `ignoreMaxGap` and `singleAddress` itself for single-address chains.
 */
export interface CreateAddressOpts {
  /** Skip the limit on consecutive unused addresses. */
  ignoreMaxGap?: boolean;
  isChange?: boolean;
  /** BCH only: return the legacy address format instead of cashaddr. */
  noCashAddr?: boolean;
  /** Return the wallet's first address instead of deriving a new one. */
  singleAddress?: boolean;
  /** Skip migrating a legacy wallet while reading it. */
  doNotMigrate?: boolean;
}

/**
 * The query of `GET /v2/addresses/`. `GET /v1/addresses/` uses the same query with noChange defaulting
 * to '1'. Addresses arrive comma-separated, as a repeated parameter, or both.
 */
export interface AddressesQuery {
  limit?: UnsignedIntString;
  skip?: UnsignedIntString;
  reverse?: string;
  addresses?: QueryParam;
  /** '1' or 'true' leaves out change addresses. */
  noChange?: string;
}

/**
 * Options for a wallet balance. The service's own callers also pass the wallet they already
 * fetched, and the status options they were given.
 */
export interface GetBalanceOpts {
  twoStep?: boolean;
  tokenAddress?: string | null;
  multisigContractAddress?: string | null;
  network?: string | null;
  chain?: string;
  /** A wallet the caller already fetched, to save a read. */
  wallet?: Wallet;
}

/**
 * The query of `GET /v1/balance/`. The parser rejects a non-empty coin, because the balance is
 * always for the wallet's own chain.
 */
export interface BalanceQuery {
  coin?: string;
  twoStep?: string;
  tokenAddress?: string;
  multisigContractAddress?: string;
}

export interface GetBalanceAtTimeOpts {
  /** A date or time that bitcore-node accepts. */
  time: string;
  tokenAddress?: string;
}

/** The time and query of `GET /v1/balance/:time/`. */
export interface BalanceAtTimeRequest {
  time: NonEmptyString;
  tokenAddress?: string;
}

/**
 * Options for send-max info. The service checks that at most one of feeLevel and feePerKb is set,
 * and checks each against the wallet's chain. Proposal creation also passes `numSignatures`.
 */
export interface GetSendMaxInfoOpts {
  /**
   * A fee level name, e.g. 'normal'. The service uses 'normal' when neither fee option is set.
   * `GET /v1/sendmaxinfo/` passes `Number(feeLevel)` instead, as it always has: a name arrives as
   * NaN, which the service ignores, and any other number fails the fee level check.
   */
  feeLevel?: string | number;
  feePerKb?: number;
  txType?: number;
  excludeUnconfirmedUtxos?: boolean;
  returnInputs?: boolean;
  numSignatures?: number;
}

export interface SendMaxInfoQuery {
  feePerKb?: UnsignedDecimalString;
  feeLevel?: string;
  txType?: UnsignedIntString;
  excludeUnconfirmedUtxos?: string;
  returnInputs?: string;
}

/** Options for a UTXO lookup: the wallet's UTXOs, or those of one address on the wallet's network. */
export interface GetUtxosOpts {
  // if addresses, it should be a string array with exactly one element
  addresses?: [string];
}

/**
 * The query of `GET /v1/utxos/`. The parser also rejects more than one comma-separated address.
 * An empty value is treated as absent.
 */
export interface UtxosQuery {
  addresses?: string;
}

export interface GetCoinsForTxOpts {
  txId: string;
}

/** The query of `GET /v1/txcoins/`. Clients also send coin and network, which the service ignores. */
export interface TxCoinsQuery {
  txId: NonEmptyString;
}

/**
 * Options for a raw broadcast. The service defaults the chain and network, and checks both against
 * the supported chains and networks. network must be present, but a null or empty network means
 * livenet, and a null chain or coin means the default chain.
 */
export interface BroadcastRawTxOpts {
  /** One raw transaction, or several that bitcore-node broadcasts as a batch. */
  rawTx: NonEmptyString | (NonEmptyString[] & tags.MinItems<1>);
  network: string | null;
  chain?: string | null;
  /** @deprecated Use chain. */
  coin?: string | null;
}
