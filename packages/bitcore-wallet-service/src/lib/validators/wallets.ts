import { Validation } from '@bitpay-labs/crypto-wallet-core';
import EmailValidator from 'email-validator';
import typia from 'typia';
import { Common } from '../common';
import { MULTISIG_PREFERENCES, TOKEN_ADDRESS_PREFERENCES } from '../model/preferences';
import { type ParseResult, dropNulls, invalid, parser, pruneCopy, validator, withOverrides } from './helpers';
import { parseNumberFormatQuery } from './transactions';
import type { Entries } from '../../types/common';
import type {
  AddAccessOpts,
  AllWalletsStatusQuery,
  CopayerStatusQuery,
  CreateWalletOpts,
  FlagsQuery,
  GetFlagsOpts,
  GetStatusOpts,
  GetWalletFromIdentifierOpts,
  JoinWalletOpts,
  WalletByIdentifierQuery,
  WalletPreferences,
  WalletStatusV2Query,
  WalletStatusV3Query
} from '../../types/wallets';

const { Constants } = Common;

/** Validates a create-wallet request body. Top-level null fields are removed. */
export const parseCreateWallet = parser(
  typia.createValidate<CreateWalletOpts>(),
  pruneCopy(typia.misc.createPrune<CreateWalletOpts>()),
  dropNulls
);

/**
 * Restriction keys must start with a letter and must not be toBSON: the BSON serializer throws on
 * _bsontype and toBSON keys, and by then the wallet's copayer lookups have already been deleted.
 */
const RESTRICTION_KEY = /^(?!toBSON$)[A-Za-z]\w*$/;
const validateAddAccess = parser(
  typia.createValidate<AddAccessOpts>(),
  pruneCopy(typia.misc.createPrune<AddAccessOpts>()),
  dropNulls
);

/** Validates an add-access request body, including its restriction keys. Top-level null fields are removed. */
export function parseAddAccess(input: unknown, copayerId: unknown): ParseResult<AddAccessOpts> {
  const result = validateAddAccess(withOverrides(input, { copayerId }));
  if (!result.success) return result;

  const { restrictions } = result.data;
  if (restrictions && typeof restrictions === 'object' && !Object.keys(restrictions).every(k => RESTRICTION_KEY.test(k))) {
    return invalid('restrictions');
  }
  return result;
}

/** Validates a join-wallet request body. Top-level null fields are removed. */
const validateJoinWallet = parser(
  typia.createValidate<JoinWalletOpts>(),
  pruneCopy(typia.misc.createPrune<JoinWalletOpts>()),
  dropNulls
);

export function parseJoinWallet(body: unknown, walletId: unknown) {
  return validateJoinWallet(withOverrides(body, { walletId }));
}

function statusFlags(query: WalletStatusV2Query): GetStatusOpts {
  return {
    includeExtendedInfo: query.includeExtendedInfo === '1',
    twoStep: query.twoStep === '1'
  };
}

export const parseWalletStatusV2Query = parser(typia.createValidate<WalletStatusV2Query>(), statusFlags);

const validateWalletStatusV3 = validator(typia.createValidate<WalletStatusV3Query>());
const validateAllWalletsStatus = validator(typia.createValidate<AllWalletsStatusQuery>());
const validateCopayerStatus = validator(typia.createValidate<CopayerStatusQuery>());

function statusOptions(query: WalletStatusV3Query | AllWalletsStatusQuery): ParseResult<GetStatusOpts> {
  // Wallet queries have always treated an empty format as absent.
  const format = parseNumberFormatQuery({ numberFormat: query.numberFormat || undefined });
  if (!format.success) return format;
  return {
    success: true,
    data: { ...statusFlags(query), includeServerMessages: query.serverMessageArray === '1', ...format.data }
  };
}

export function parseWalletStatusV3Query(input: unknown): ParseResult<GetStatusOpts> {
  const result = validateWalletStatusV3(input);
  if (!result.success) return result;
  const flags = statusOptions(result.data);
  if (!flags.success) return flags;
  const { tokenAddress, multisigContractAddress, network } = result.data;
  return { success: true, data: { ...flags.data, tokenAddress, multisigContractAddress, network } };
}

/** Resolve only authenticated copayers. Each failure is subject to the route's silentFailure handling. */
export function parseAllWalletsStatusQuery(input: unknown): ParseResult<{
  silentFailure: boolean;
  forCopayer: (copayerId: string) => ParseResult<GetStatusOpts[]>;
}> {
  const result = validateAllWalletsStatus(input);
  if (!result.success) return result;
  const query = result.data;
  const flags = statusOptions(query);
  if (!flags.success) return flags;

  const forCopayer = (copayerId: string): ParseResult<GetStatusOpts[]> => {
    const nested = query[copayerId];
    const getParam = (param: string) => query[`${copayerId}:${param}`] ||
      (typeof nested === 'object' && !Array.isArray(nested) ? nested[param] : undefined);

    const copayer = validateCopayerStatus({
      tokenAddress: getParam('tokenAddress') || undefined,
      multisigContractAddress: getParam('multisigContractAddress') || null,
      network: getParam('network') || null
    });
    if (!copayer.success) return copayer;
    const { tokenAddress: tokens, multisigContractAddress, network } = copayer.data;
    const options = { ...flags.data, multisigContractAddress, network };
    if (!tokens) return { success: true, data: [options] };

    const addresses = [null, ...(Array.isArray(tokens) ? tokens : [tokens])];
    return { success: true, data: addresses.map(tokenAddress => ({ ...options, tokenAddress })) };
  };

  return { success: true, data: { silentFailure: query.silentFailure === '1', forCopayer } };
}

const validateWalletByIdentifierQuery = parser(typia.createValidate<WalletByIdentifierQuery>(), query => {
  const lookup: GetWalletFromIdentifierOpts = {
    identifier: query.identifier,
    walletCheck: query.walletCheck === '1' || query.walletCheck === 'true'
  };
  const status: GetStatusOpts = { includeExtendedInfo: query.includeExtendedInfo === '1' };
  return { lookup, status };
});

export function parseWalletByIdentifierQuery(query: unknown, identifier: unknown) {
  return validateWalletByIdentifierQuery(withOverrides(query, { identifier }));
}

export const parseFlagsQuery = parser(typia.createValidate<FlagsQuery>(), ({ account }): GetFlagsOpts => ({
  account: account ? parseInt(account) : 0
}));

const isCopayerLookup = typia.createIs<{ copayerId: string; signature?: unknown }>();

/** Skip malformed entries without rejecting the whole list. The route verifies each signature. */
export const parseWalletsExist = parser(typia.createValidate<{ copayers: unknown[] }>(), ({ copayers }) =>
  copayers.filter(isCopayerLookup).map(({ copayerId, signature }) => ({ copayerId, signature }))
);

// Typia checks the shape. Formats that depend on runtime libraries (email syntax, per-chain address
// encoding) can't be written as a Typia type, so they are checked here on the values that are set.
const validatePreferencesShape = parser(
  typia.createValidate<WalletPreferences>(),
  pruneCopy(typia.misc.createPrune<WalletPreferences>())
);

/**
 * Validates a save-preferences request body, including email, language, unit and address formats.
 * Null and empty values are accepted.
 */
export function parseSavePreferences(input: unknown): ParseResult<WalletPreferences> {
  const result = validatePreferencesShape(input);
  if (!result.success) return result;

  const prefs = result.data;

  if (prefs.email && !EmailValidator.validate(prefs.email)) return invalid('email');
  if (prefs.language && prefs.language.length !== 2) return invalid('language');
  if (prefs.unit && !['btc', 'bit'].includes(prefs.unit.toLowerCase())) return invalid('unit');

  for (const [name, chain] of Object.entries(TOKEN_ADDRESS_PREFERENCES) as Entries<typeof TOKEN_ADDRESS_PREFERENCES>) {
    const addresses = prefs[name];
    if (!addresses) continue;
    if (!addresses.every(a => Validation.validateAddress(chain, 'mainnet', a))) return invalid(name);
    if (name === 'arcTokenAddresses' && addresses.some(a => a.toLowerCase() === Constants.ARC.USDC_CONTRACT_ADDRESS)) {
      return invalid(name);
    }
  }
  for (const [name, chain] of Object.entries(MULTISIG_PREFERENCES) as Entries<typeof MULTISIG_PREFERENCES>) {
    const infos = prefs[name];
    if (!infos) continue;
    if (!infos.every(x => Validation.validateAddress(chain, 'mainnet', x.multisigContractAddress))) return invalid(name);
  }
  return result;
}
