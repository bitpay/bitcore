import { pick } from 'lodash';
import { brazeEndpoint, validBrazeKey } from '../brazeConfig';

export const PRICE_ALERT_DEFAULTS = {
  enabled: true,
  workerEnabled: true,
  pollIntervalMs: 60000,
  maxEnabledRules: 20,
  thresholds: [5, 10, 15, 20],
  campaignId: '',
  appleMessageVariationId: '',
  androidMessageVariationId: ''
};

export type PriceAlertOptions = typeof PRICE_ALERT_DEFAULTS;

export interface PriceAlertBrazeTarget {
  readonly messagesSendUrl: string;
  readonly authorization: string;
}

export const MAX_TIMER_MS = 2_147_483_647;

export function validatePriceAlertCoinGeckoSettings(settings?: { api?: unknown; apiKey?: unknown }): void {
  // CoinGecko appends request paths directly to the configured base. Validate it as supplied.
  const api = settings?.api;
  try {
    if (typeof api !== 'string' || !/^https?:\/\/[^/]/i.test(api) || /[\s\p{Cc}\\?#]/u.test(api)) throw new Error();
    const endpoint = new URL(api);
    if (!endpoint.hostname || endpoint.username || endpoint.password) throw new Error();
  } catch {
    throw new Error('coinGecko.api must be an absolute HTTP or HTTPS base URL with an optional path prefix');
  }
}

export function validatePriceAlertBrazeSettings(
  settings?: { pushServerUrlBraze?: unknown; authorizationKeyBraze?: unknown },
  options: PriceAlertOptions = PRICE_ALERT_DEFAULTS
): PriceAlertBrazeTarget {
  const messagesSendUrl = brazeEndpoint(settings?.pushServerUrlBraze, 'messages/send');
  if (!messagesSendUrl) {
    throw new Error('pushNotificationsOpts.pushServerUrlBraze must be an absolute HTTP or HTTPS base URL with an optional path prefix');
  }
  const key = settings?.authorizationKeyBraze;
  if (!validBrazeKey(key)) {
    throw new Error('pushNotificationsOpts.authorizationKeyBraze must be a non-placeholder token containing only visible ASCII characters');
  }
  const reporting = ['campaignId', 'appleMessageVariationId', 'androidMessageVariationId'] as const;
  if (reporting.some(field => options[field] !== '')) {
    for (const field of reporting) {
      const id = options[field];
      if (typeof id !== 'string' || !id.length || id !== id.trim() || id.length > 256) {
        throw new Error(`Invalid priceAlertsOpts.${field}: Braze campaign reporting requires a campaign ID and both push variation IDs`);
      }
    }
  }
  return { messagesSendUrl, authorization: 'Bearer ' + key };
}

export function priceAlertOptions(opts: Partial<PriceAlertOptions> = {}): PriceAlertOptions {
  const result = { ...PRICE_ALERT_DEFAULTS, ...pick(opts, Object.keys(PRICE_ALERT_DEFAULTS)) };
  const thresholds = Array.isArray(result.thresholds) ? [...new Set(result.thresholds)] : [];
  if (!thresholds.length || thresholds.some(value => !Number.isFinite(value) || value <= 0)) {
    throw new Error('priceAlertsOpts.thresholds must be a nonempty array of positive finite percentages');
  }
  result.thresholds = thresholds;
  for (const key of ['enabled', 'workerEnabled']) {
    if (typeof result[key] !== 'boolean') throw new Error(`priceAlertsOpts.${key} must be boolean`);
  }
  for (const key of ['pollIntervalMs', 'maxEnabledRules']) {
    if (!Number.isSafeInteger(result[key]) || result[key] <= 0) {
      throw new Error(`priceAlertsOpts.${key} must be a positive integer`);
    }
  }
  if (result.pollIntervalMs > MAX_TIMER_MS) throw new Error(`priceAlertsOpts.pollIntervalMs must be <= ${MAX_TIMER_MS}`);
  return result;
}
