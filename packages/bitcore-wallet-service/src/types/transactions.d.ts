import type { ApiNumberFormat, Numeric, UnsignedIntString } from './common';
import type { Wallet } from '../lib/model/wallet';
import type { tags } from 'typia';

/** Fields from a wallet UTXO that can be sent back as a proposal input. */
interface TxInput {
  address?: string;
  txid?: string;
  vout?: number;
  outputIndex?: number;
  scriptPubKey?: string;
  satoshis?: Numeric;
  amount?: Numeric;
  confirmations?: number;
  locked?: boolean;
  spent?: boolean;
  path?: string;
  publicKeys?: string[];
  isChange?: boolean;
}

/**
 * One output of a new proposal. The parser also requires a toAddress unless the output has a
 * script, and an amount unless the proposal uses sendMax. Address and amount formats depend on the
 * wallet's chain, so the service checks them.
 */
export interface TxOutput {
  toAddress?: string | null;
  amount?: Numeric | null;
  /** Encrypted by the client. Clients send null for no message. */
  message?: string | null;
  script?: string | null;
  sourceAddress?: string | null;
  data?: string | null;
  gasLimit?: Numeric | null;
  tag?: Numeric | null;
  /** Solana checks the account, token program and rent against the wallet. */
  createAta?: {
    owner?: unknown;
    tokenProgram?: unknown;
    rentLamports?: unknown;
  } | null;
}

/**
 * XRP flags: a comma-delimited list of flag names, or the numeric flags, which may combine several.
 * The XRP transaction builder checks the names and passes numbers through as given.
 */
type XrpFlags = string | (number & tags.Type<'uint32'>);

/**
 * Options for a new proposal. Fees, inputs and chain-specific fields are checked against the wallet
 * by the service. The parsers set `txpVersion` and `numberFormat`, and `POST /v2/txproposals/` sets `noCashAddr`.
 */
export interface CreateTxOpts {
  outputs: TxOutput[] & tags.MinItems<1>;
  txProposalId?: string;
  coin?: string;
  chain?: string;
  /** Encrypted by the client. */
  message?: string;
  feeLevel?: string;
  feePerKb?: Numeric;
  fee?: Numeric;
  changeAddress?: string;
  sendMax?: boolean;
  payProUrl?: string;
  excludeUnconfirmedUtxos?: boolean;
  dryRun?: boolean;
  inputs?: TxInput[];
  utxosToExclude?: string[];
  instantAcceptanceEscrow?: Numeric | boolean;
  /** Client-defined metadata stored on the proposal. */
  customData?: unknown;
  /** Legacy clients put call data on the proposal instead of its first output. */
  data?: string;
  invoiceID?: string;
  noShuffleOutputs?: boolean;
  signingMethod?: string;
  tokenAddress?: string;
  multisigContractAddress?: string;
  multiSendContractAddress?: string;
  isTokenSwap?: boolean;
  enableRBF?: boolean;
  replaceTxByFee?: boolean;
  txType?: Numeric;
  gasPrice?: number;
  maxGasFee?: number;
  priorityGasFee?: number;
  gasLimit?: number;
  gasLimitBuffer?: number;
  priorityFeePercentile?: number;
  nonce?: Numeric;
  deferNonce?: boolean;
  multiTx?: boolean;
  from?: string;
  blockHash?: string;
  blockHeight?: number;
  nonceAddress?: string;
  category?: string;
  priorityFee?: number;
  computeUnits?: number;
  memo?: string;
  decimals?: number;
  fromAta?: string;
  numSignatures?: number;
  refreshOnPublish?: boolean;
  flags?: XrpFlags;
  destinationTag?: Numeric;
  txpVersion?: number;
  noCashAddr?: boolean;
  numberFormat?: ApiNumberFormat;
}

/** Allows null for each optional field of T. */
type NullableOptionals<T> = { [K in keyof T]: undefined extends T[K] ? T[K] | null : T[K] };

/**
 * A create-proposal body as clients send it. They may send null for any optional field, and the
 * service has always accepted that: it stores some nulls as given, and its `isNaN` checks tell a
 * null fee or feePerKb from an absent one. The service's own callers use CreateTxOpts.
 */
export type CreateTxRequest = NullableOptionals<CreateTxOpts>;

/** Identifies a proposal of the authenticated wallet. Routes take it from the URL. */
export interface TxProposalRef {
  txProposalId: string;
}

/**
 * An EVM signature as ethers' `Signature.from` reads it from JSON: r and s with v or yParity, or r
 * with the EIP-2098 yParityAndS. A serialized ethers Signature (r, s, v) is the first form. The
 * chain checks the values when it applies the signature.
 */
type EvmSignature =
  | { r: string; s: string; v: Numeric; yParity?: 0 | 1; yParityAndS?: string }
  | { r: string; s: string; yParity: 0 | 1; v?: Numeric; yParityAndS?: string }
  | { r: string; yParityAndS: string; s?: string; yParity?: 0 | 1; v?: number };

/** A serialized signature, which every chain accepts, or a structured EVM signature. */
export type TxSignature = string | EvmSignature;

export interface SignTxOpts extends TxProposalRef {
  signatures: TxSignature[];
  /** EVM and XRP only: the nonce the client signed with. */
  nonce?: Numeric;
  maxTxpVersion?: number;
  supportBchSchnorr?: boolean;
  numberFormat?: ApiNumberFormat;
}

export interface PrepareTxOpts extends TxProposalRef {
  numberFormat?: ApiNumberFormat;
}

export interface PublishTxOpts extends TxProposalRef {
  proposalSignature: string;
  noCashAddr?: boolean;
  numberFormat?: ApiNumberFormat;
}

export interface RejectTxOpts extends TxProposalRef {
  /** Encrypted by the client. */
  reason?: string | null;
}

export interface GetTxByHashOpts {
  txid: string;
}

export interface GetPendingTxsOpts {
  noCashAddr?: boolean;
  numberFormat?: ApiNumberFormat;
  tokenAddress?: string | null;
  multisigContractAddress?: string | null;
  network?: string | null;
  /** A wallet the caller already fetched, to save a read. */
  wallet?: Wallet;
}

export interface GetTxHistoryOpts {
  skip?: number;
  limit?: number;
  reverse?: boolean;
  includeExtendedInfo?: boolean;
  tokenAddress?: string;
  multisigContractAddress?: string;
}

/** The query of the routes that format numbers in the proposals they return. */
export interface NumberFormatQuery {
  numberFormat?: ApiNumberFormat;
}

export interface TxHistoryQuery {
  skip?: UnsignedIntString;
  limit?: UnsignedIntString;
  reverse?: string;
  includeExtendedInfo?: string;
  tokenAddress?: string;
  multisigContractAddress?: string;
}
