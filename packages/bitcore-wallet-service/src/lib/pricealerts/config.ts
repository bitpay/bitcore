export const PRICE_ALERT_DEFAULTS = {
  enabled: true,
  workerEnabled: true,
  pollIntervalMs: 60000,
  maxSourceAgeMs: 300000,
  coinGeckoBatchSize: 100,
  brazeTimeoutMs: 10000,
  brazeConcurrency: 2,
  maxEnabledRules: 50,
  campaignId: '',
  appleMessageVariationId: '',
  androidMessageVariationId: ''
};

export type PriceAlertOptions = typeof PRICE_ALERT_DEFAULTS;

export interface PriceAlertBrazeTarget {
  readonly messagesSendUrl: string;
  readonly authorization: string;
}

const MAX_TIMER_MS = 2_147_483_647;

export function validatePriceAlertBrazeSettings(
  settings?: { pushServerUrlBraze?: unknown; authorizationKeyBraze?: unknown },
  options: PriceAlertOptions = PRICE_ALERT_DEFAULTS
): PriceAlertBrazeTarget {
  let messagesSendUrl: string;
  try {
    const raw = settings?.pushServerUrlBraze;
    const base = typeof raw === 'string' ? raw.trim() : '';
    if (!/^https?:\/\//i.test(base) || /[\s\p{Cc}\\?#]/u.test(base)) throw new Error();
    const endpoint = new URL(base);
    if (!endpoint.hostname || endpoint.username || endpoint.password) throw new Error();
    endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/messages/send';
    messagesSendUrl = endpoint.href;
  } catch {
    throw new Error('pushNotificationsOpts.pushServerUrlBraze must be an absolute HTTP or HTTPS base URL with an optional path prefix');
  }
  const key = settings?.authorizationKeyBraze;
  // Delivery uses this value verbatim in a Bearer header. Validate its exact bytes.
  if (typeof key !== 'string' || !key || /[^\x21-\x7e]/.test(key) || key.toLowerCase() === 'you_have_to_put_something_here') {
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
  const result = { ...PRICE_ALERT_DEFAULTS, ...opts };
  for (const key of ['enabled', 'workerEnabled']) {
    if (typeof result[key] !== 'boolean') throw new Error(`priceAlertsOpts.${key} must be boolean`);
  }
  for (const key of ['pollIntervalMs', 'maxSourceAgeMs', 'coinGeckoBatchSize', 'brazeTimeoutMs', 'brazeConcurrency', 'maxEnabledRules']) {
    if (!Number.isSafeInteger(result[key]) || result[key] <= 0) {
      throw new Error(`priceAlertsOpts.${key} must be a positive integer`);
    }
  }
  if (result.coinGeckoBatchSize > 515) throw new Error('priceAlertsOpts.coinGeckoBatchSize must be <= 515');
  for (const key of ['pollIntervalMs', 'brazeTimeoutMs'] as const) {
    if (result[key] > MAX_TIMER_MS) throw new Error(`priceAlertsOpts.${key} must be <= ${MAX_TIMER_MS}`);
  }
  return result;
}
