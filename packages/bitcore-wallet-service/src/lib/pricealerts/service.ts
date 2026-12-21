import { CoinGeckoService, canonicalCoinGeckoAsset } from '../../externalservices/coingecko';
import { Constants } from '../common/constants';
import { Defaults } from '../common/defaults';
import { ClientError } from '../errors/clienterror';
import { isValidBrazeExternalUserId, normalizeBrazeDeviceId } from '../model/pricealert';
import type { PriceAlertOptions } from './config';
import type { PriceAlertStorage } from './storage';
import type { PriceAlertRegistration, PriceAlertRule, ResolvedPriceAlertAsset } from '../model/pricealert';

const requiredRegistrationFields = ['externalUserId', 'priceAlertsEnabled', 'pushEnabled'];

// Only explicit asset errors expose their HTTP status and message.
// Keep driver codes and internal error details out of the HTTP response.
export class PriceAlertAssetError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }

  static rethrow(err: unknown): never {
    const { statusCode, message } = (err ?? {}) as { statusCode?: number; message?: unknown };
    if (Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 599) {
      throw new PriceAlertAssetError(statusCode, typeof message === 'string' ? message : 'Asset lookup failed');
    }
    throw err;
  }
}

function fieldsOnly(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new ClientError('BADREQUEST', 'Unsupported field');
}

function publicRegistration(registration: PriceAlertRegistration) {
  return registration ? {
    registered: true, externalUserId: registration.externalUserId,
    brazeDeviceId: normalizeBrazeDeviceId(registration.brazeDeviceId),
    priceAlertsEnabled: registration.priceAlertsEnabled, pushEnabled: registration.pushEnabled
  } : { registered: false };
}

function publicRule(rule: PriceAlertRule) {
  return {
    assetKey: rule.assetKey, ...(rule.coin ? { coin: rule.coin } : {}),
    ...(rule.chain ? { chain: rule.chain, tokenAddress: rule.tokenAddress } : {}),
    name: rule.name, symbol: rule.symbol, thresholdPct: rule.thresholdPct, code: rule.code
  };
}

export class PriceAlertService {
  constructor(private storage: PriceAlertStorage, private provider: CoinGeckoService, private options: PriceAlertOptions) {}

  async register(ownerId: string, body: Record<string, unknown>) {
    fieldsOnly(body, [...requiredRegistrationFields, 'brazeDeviceId']);
    if ('brazeDeviceId' in body && body.brazeDeviceId !== null) {
      const brazeDeviceId = normalizeBrazeDeviceId(body.brazeDeviceId);
      if (!brazeDeviceId) throw new ClientError('BADREQUEST', 'brazeDeviceId must be a device UUID or null');
      body = { ...body, brazeDeviceId };
    }
    if ('externalUserId' in body && !isValidBrazeExternalUserId(body.externalUserId)) {
      throw new ClientError('BADREQUEST', 'externalUserId must be a nonempty string of at most 256 characters');
    }
    for (const field of ['priceAlertsEnabled', 'pushEnabled']) {
      if (field in body && typeof body[field] !== 'boolean') throw new ClientError('BADREQUEST', `${field} must be boolean`);
    }
    const registration = await this.storage.getRegistration(ownerId);
    if (!registration && requiredRegistrationFields.some(field => !(field in body))) {
      throw new ClientError('BADREQUEST', 'Initial registration requires externalUserId, priceAlertsEnabled and pushEnabled');
    }
    if (Object.keys(body).length) await this.storage.saveRegistration(ownerId, body);
    return publicRegistration(await this.storage.getRegistration(ownerId));
  }

  async list(ownerId: string) {
    const registration = await this.storage.getRegistration(ownerId);
    const rules = await this.storage.listRules(ownerId);
    return { registration: publicRegistration(registration), alerts: rules.map(publicRule) };
  }

  private validateSelector(query: Record<string, unknown>, disabling = false) {
    fieldsOnly(query, ['coin', 'chain', 'tokenAddress']);
    for (const [key, value] of Object.entries(query)) {
      if (disabling && key === 'coin' && query.tokenAddress) continue;
      if (typeof value !== 'string' || !value.trim()) throw new ClientError('BADREQUEST', `Invalid ${key}`);
    }
    try {
      return canonicalCoinGeckoAsset(query, disabling);
    } catch (err) {
      PriceAlertAssetError.rethrow(err);
    }
  }

  async save(ownerId: string, query: Record<string, unknown>, body: Record<string, unknown>) {
    fieldsOnly(body, ['thresholdPct', 'code']);
    if (!this.options.thresholds.includes(body.thresholdPct as number)) throw new ClientError('BADREQUEST', 'Invalid thresholdPct');
    const code = typeof body.code === 'string' ? body.code.toUpperCase() : '';
    if (!Defaults.FIAT_CURRENCIES.some(fiat => fiat.code === code)) throw new ClientError('BADREQUEST', 'Unsupported fiat code');
    const selector = this.validateSelector(query);
    if (selector.chain === Constants.EVM_CHAINS.ARC && selector.tokenAddress === Constants.ARC.USDC_CONTRACT_ADDRESS) {
      throw new ClientError('BADREQUEST', 'Use coin=arc for native USDC on Arc');
    }
    if (!await this.storage.getRegistration(ownerId)) throw new ClientError('PRICE_ALERTS_UNREGISTERED', 'Register before saving alerts');

    const saveIfResolved = (resolved?: ResolvedPriceAlertAsset) => this.storage.withRuleLock(ownerId, async () => {
      const current = await this.storage.getRule(ownerId, selector.assetKey);
      // Only the second pass has a resolved asset. It may create a rule, never edit or re-enable one.
      if (resolved && current) {
        if (current.enabled && current.thresholdPct === body.thresholdPct && current.code === code) return publicRule(current);
        throw new PriceAlertAssetError(409, 'Price alert changed during asset lookup');
      }
      if (!current?.enabled && await this.storage.countEnabledRules(ownerId) >= this.options.maxEnabledRules) {
        throw new ClientError('PRICE_ALERTS_LIMIT', 'Maximum enabled price alerts reached');
      }
      if (!current && !resolved) return null;
      const storedAsset = current ? {
        ...selector, providerId: current.providerId, name: current.name, symbol: current.symbol
      } : resolved;
      if (storedAsset.tokenAddress) delete storedAsset.coin;
      await this.storage.saveRule(ownerId, storedAsset, body.thresholdPct as number, code);
      return publicRule(await this.storage.getRule(ownerId, selector.assetKey));
    });

    // Resolve new assets outside the lock, then recheck capacity before writing.
    const saved = await saveIfResolved();
    if (saved) return saved;
    const resolved = await this.provider.resolvePriceAlertAsset(selector).catch(PriceAlertAssetError.rethrow);
    return saveIfResolved(resolved);
  }

  async disable(ownerId: string, query: Record<string, unknown>) {
    const asset = this.validateSelector(query, true);
    await this.storage.withRuleLock(ownerId, () => this.storage.disableRule(ownerId, asset.assetKey));
    return { disabled: true };
  }
}
