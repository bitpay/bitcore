import type { ApiNumberFormat, NonEmptyString, QueryParam, UnsignedIntString } from './common';
import type { MULTISIG_PREFERENCES, TOKEN_ADDRESS_PREFERENCES } from '../lib/model/preferences';

export interface CreateWalletOpts {
  id?: string;
  name: NonEmptyString;
  m: number;
  n: number;
  pubKey: string;
  coin?: string;
  chain?: string;
  network?: string;
  singleAddress?: boolean;
  account?: number;
  usePurpose48?: boolean;
  useNativeSegwit?: boolean;
  segwitVersion?: number;
  nativeCashAddr?: boolean;
  hardwareSourcePublicKey?: string;
  clientDerivedPublicKey?: string;
  tssVersion?: number;
  tssKeyId?: string;
  tssKeygenCopayerId?: string;
}

export interface AddAccessOpts {
  copayerId: string;
  requestPubKey: string;
  signature: string;
  name?: string;
  restrictions?: string | Record<string, boolean | number | string>;
}

export interface JoinWalletOpts {
  walletId: string;
  name: NonEmptyString;
  xPubKey: string;
  requestPubKey: string;
  copayerSignature: string;
  coin?: string;
  chain?: string;
  hardwareSourcePublicKey?: string;
  clientDerivedPublicKey?: string;
  customData?: string;
  dryRun?: boolean;
  tssKeygenChain?: string;
}

interface MultisigInfo {
  multisigContractAddress: string;
  walletName?: string;
  n?: number | string;
  m?: number | string;
  tokenAddresses?: string[];
  maticTokenAddresses?: string[];
}

export type WalletPreferences = {
  email?: string | null;
  language?: string | null;
  unit?: string | null;
} & {
  -readonly [K in keyof typeof TOKEN_ADDRESS_PREFERENCES]?: string[] | null;
} & {
  -readonly [K in keyof typeof MULTISIG_PREFERENCES]?: MultisigInfo[] | null;
};

/** Direct service callers may supply additional preferences. Only recognized keys are stored. */
export type SavePreferencesOpts = WalletPreferences & Record<string, unknown>;

export interface GetStatusOpts {
  includeExtendedInfo?: boolean;
  twoStep?: boolean;
  includeServerMessages?: boolean;
  tokenAddress?: string | null;
  multisigContractAddress?: string | null;
  network?: string | null;
  numberFormat?: ApiNumberFormat;
}

export interface GetWalletFromIdentifierOpts {
  identifier: string;
  walletCheck?: boolean;
}

export interface GetFlagsOpts {
  account: number;
}

export interface WalletStatusV2Query {
  includeExtendedInfo?: string;
  twoStep?: string;
}

export interface WalletStatusV3Query extends WalletStatusV2Query {
  serverMessageArray?: string;
  tokenAddress?: string;
  multisigContractAddress?: string;
  network?: string;
  numberFormat?: string;
}

/**
 * Per-copayer options arrive as `<copayerId>:<param>=value` or `<copayerId>[<param>]=value`,
 * so everything besides the flags is keyed by copayer id.
 */
export interface AllWalletsStatusQuery {
  includeExtendedInfo?: string;
  twoStep?: string;
  silentFailure?: string;
  serverMessageArray?: string;
  numberFormat?: string;
  [copayerParam: string]: QueryParam | { [param: string]: QueryParam } | undefined;
}

/** One copayer's options, read from an {@link AllWalletsStatusQuery}. */
export type CopayerStatusQuery = Pick<GetStatusOpts, 'multisigContractAddress' | 'network'> & {
  tokenAddress?: QueryParam;
};

export interface WalletByIdentifierQuery {
  identifier: string;
  walletCheck?: string;
  includeExtendedInfo?: string;
}

export interface FlagsQuery {
  account?: UnsignedIntString;
}
