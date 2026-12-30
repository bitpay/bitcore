import { Validation } from '@bitpay-labs/crypto-wallet-core';
import EmailValidator from 'email-validator';
import typia from 'typia';
import { Common } from '../common';
import { MULTISIG_PREFERENCES, TOKEN_ADDRESS_PREFERENCES } from '../model/preferences';
import { type ParseResult, dropNulls, invalid, parser } from './helpers';
import type { Entries } from '../../types/common';
import type {
  AddAccessOpts,
  AllWalletsStatusQuery,
  CopayerStatusQuery,
  CreateWalletOpts,
  FlagsQuery,
  JoinWalletOpts,
  SavePreferencesOpts,
  WalletByIdentifierQuery,
  WalletStatusV2Query,
  WalletStatusV3Query
} from '../../types/wallets';

const { Constants } = Common;

/** Validates a create-wallet request body. Top-level null fields are removed. */
export const parseCreateWallet = parser(typia.createValidate<CreateWalletOpts>(), dropNulls);

/**
 * Restriction keys must start with a letter and must not be toBSON: the BSON serializer throws on
 * _bsontype and toBSON keys, and by then the wallet's copayer lookups have already been deleted.
 */
const RESTRICTION_KEY = /^(?!toBSON$)[A-Za-z]\w*$/;
const validateAddAccess = parser(typia.createValidate<AddAccessOpts>(), dropNulls);

/** Validates an add-access request body, including its restriction keys. Top-level null fields are removed. */
export function parseAddAccess(input: unknown): ParseResult<AddAccessOpts> {
  const result = validateAddAccess(input);
  if (!result.success) return result;

  const { restrictions } = result.data;
  if (restrictions && typeof restrictions === 'object' && !Object.keys(restrictions).every(k => RESTRICTION_KEY.test(k))) {
    return invalid('restrictions');
  }
  return result;
}

/** Validates a join-wallet request body. Top-level null fields are removed. */
export const parseJoinWallet = parser(typia.createValidate<JoinWalletOpts>(), dropNulls);

/** Validates the query of `GET /v2/wallets/`. */
export const parseWalletStatusV2Query = parser(typia.createValidate<WalletStatusV2Query>());

/** Validates the query of `GET /v3/wallets/`. */
export const parseWalletStatusV3Query = parser(typia.createValidate<WalletStatusV3Query>());

/** Validates the query of `GET /v1/wallets/all/`, including its per-copayer parameters. */
export const parseAllWalletsStatusQuery = parser(typia.createValidate<AllWalletsStatusQuery>());

/** Validates one copayer's status options from `GET /v1/wallets/all/`. */
export const parseCopayerStatusQuery = parser(typia.createValidate<CopayerStatusQuery>());

/** Validates the query of `GET /v1/wallets/:identifier/`. */
export const parseWalletByIdentifierQuery = parser(typia.createValidate<WalletByIdentifierQuery>());

/** Validates the query of `GET /v1/flags`. */
export const parseFlagsQuery = parser(typia.createValidate<FlagsQuery>());

// Typia checks the shape. Formats that depend on runtime libraries (email syntax, per-chain address
// encoding) can't be written as a Typia type, so they are checked here on the values that are set.
const validatePreferencesShape = parser(typia.createValidate<SavePreferencesOpts>());

/**
 * Validates a save-preferences request body, including email, language, unit and address formats.
 * Null and empty values are accepted.
 */
export function parseSavePreferences(input: unknown): ParseResult<SavePreferencesOpts> {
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
