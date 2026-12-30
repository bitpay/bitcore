import type { NonEmptyString, Numeric } from './common';

/**
 * Options for fee levels. The service defaults the chain and network, and checks both against the
 * supported chains and networks, because its own callers pass a wallet's chain and network too.
 */
export interface GetFeeLevelsOpts {
  /** @deprecated Use chain. Legacy clients send coin. */
  coin?: string;
  /** Optional because legacy wallets have no chain. */
  chain?: string;
  network?: string;
  /** EVM only: '2' asks for EIP-1559 levels. The service ignores any other value. */
  txType?: string;
}

/** The query of `GET /v1/feelevels/`. An empty network is treated as absent. */
export interface FeeLevelsV1Query {
  network?: string;
}

/**
 * The query of `GET /v2/feelevels/`. Empty values are treated as absent, and chain falls back to
 * coin.
 */
export interface FeeLevelsQuery {
  coin?: string;
  chain?: string;
  network?: string;
  txType?: string;
}

export interface EstimatePriorityFeeOpts {
  chain: string;
  network: string;
  /** 0 to 100. The service applies the default percentile when it is absent. */
  percentile?: number;
}

/**
 * The query of `GET /v1/priorityFee`. The parser also checks that a percentile is a number from 0
 * to 100. An empty percentile is treated as absent.
 */
export interface PriorityFeeQuery {
  chain: NonEmptyString;
  network: NonEmptyString;
  percentile?: string;
}

/**
 * Options for a gas estimate. The service picks the explorer from chain (or coin) and network and
 * forwards the whole object to bitcore-node, which reads from, to, value and data. The other
 * fields may be null: the service treats a null chain or coin as absent, and bitcore-node receives
 * the forwarded values as given.
 */
export interface EstimateGasOpts {
  chain?: string | null;
  /** @deprecated Use chain. */
  coin?: string | null;
  network?: string | null;
  from?: string | null;
  to?: string | null;
  value?: Numeric | null;
  /** Hex call data, or a multisend description that bitcore-node decodes. */
  data?: unknown;
  /** Sent by the service's own callers. bitcore-node's estimate does not read it. */
  gasPrice?: unknown;
}

/**
 * The chain options of an EVM contract lookup. The service picks the explorer from chain and
 * network, and uses the default EVM chain when chain is absent.
 */
interface EvmLookupOpts {
  chain?: string;
  /** Sent by clients instead of chain. The service does not read it. */
  coin?: string;
  network?: string;
}

/** A multisig contract instantiation lookup, after the parser removes its top-level null fields. */
export interface MultisigInstantiationInfoOpts extends EvmLookupOpts {
  /** The address that sent the instantiation transaction. */
  sender: NonEmptyString;
  /** The instantiation transaction id. */
  txId: NonEmptyString;
}

/** A multisig contract info lookup, after the parser removes its top-level null fields. */
export interface MultisigContractInfoOpts extends EvmLookupOpts {
  multisigContractAddress: NonEmptyString;
}

/** A token contract info lookup, after the parser removes its top-level null fields. */
export interface TokenContractInfoOpts extends EvmLookupOpts {
  tokenAddress: NonEmptyString;
}

/** A token allowance lookup, after the parser removes its top-level null fields. */
export interface TokenAllowanceOpts {
  chain: NonEmptyString;
  network: NonEmptyString;
  tokenAddress: NonEmptyString;
  ownerAddress: NonEmptyString;
  spenderAddress: NonEmptyString;
}

/** Options for a nonce lookup. The service uses chain, then coin, then the default EVM chain. */
export interface GetNonceOpts {
  coin?: string;
  chain?: string;
  network: string;
  address: string;
}

/**
 * The address and query of `GET /v1/nonce/:address`. The route defaults coin to eth and network to
 * livenet when they are absent or empty.
 */
export interface NonceRequest {
  address: NonEmptyString;
  coin?: string;
  chain?: string;
  network?: string;
}
