export const MAX_BRAZE_BATCH_SIZE = 50;

export const PRICE_ALERT_DEFAULTS = {
  enabled: true,
  workerEnabled: true,
  pollIntervalMs: 60000,
  maxSourceAgeMs: 300000,
  coinGeckoBatchSize: 100,
  brazeTimeoutMs: 10000,
  brazeConcurrency: 4,
  brazeBatchSize: MAX_BRAZE_BATCH_SIZE,
  brazeBatchWaitMs: 1000,
  brazeFailureThreshold: 5,
  brazeRecoveryDelayMs: 60000,
  maxReservationsPerMarket: 48,
  maxCandidatesPerMarket: 100,
  maxOutstandingDeliveries: 200,
  maxEnabledRules: 20,
  // Remove 0.1 after internal push testing.
  thresholds: [0.1, 5, 10, 15, 20],
  campaignId: '',
  appleMessageVariationId: '',
  androidMessageVariationId: ''
};

export type PriceAlertOptions = typeof PRICE_ALERT_DEFAULTS;

export interface PriceAlertBrazeTarget {
  readonly messagesSendUrl: string;
  readonly authorization: string;
}

export interface BrazeAnalyticsTarget {
  readonly usersTrackUrl: string;
  readonly authorization: string;
}

export const MAX_TIMER_MS = 2_147_483_647;

// Both endpoints use the exact, untrimmed token in their own Bearer header.
function validBrazeKey(key: unknown): key is string {
  return typeof key === 'string' && /^[\x21-\x7e]+$/.test(key) &&
    !['you_have_to_put_something_here', 'braze_bws_track_event_api_key_here'].includes(key.toLowerCase());
}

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

function brazeEndpoint(raw: unknown, path: 'messages/send' | 'users/track'): string | undefined {
  const base = typeof raw === 'string' ? raw.trim() : '';
  if (!/^https?:\/\//i.test(base) || /[\s\p{Cc}\\?#]/u.test(base)) return;
  try {
    const endpoint = new URL(base);
    if (!endpoint.hostname || endpoint.username || endpoint.password) return;
    endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/';
    return new URL(path, endpoint).href;
  } catch {
    return;
  }
}

export function priceAlertAnalyticsTarget(settings?: {
  bwsTrackEventApi?: unknown;
  bwsTrackEventApiKey?: unknown;
}): BrazeAnalyticsTarget | undefined {
  const usersTrackUrl = brazeEndpoint(settings?.bwsTrackEventApi, 'users/track');
  const key = settings?.bwsTrackEventApiKey;
  if (!usersTrackUrl || !validBrazeKey(key)) return;
  return { usersTrackUrl, authorization: 'Bearer ' + key };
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
  const result = { ...PRICE_ALERT_DEFAULTS, ...opts };
  const thresholds = Array.isArray(result.thresholds) ? [...new Set(result.thresholds)] : [];
  if (!thresholds.length || thresholds.some(value => !Number.isFinite(value) || value <= 0)) {
    throw new Error('priceAlertsOpts.thresholds must be a nonempty array of positive finite percentages');
  }
  result.thresholds = thresholds;
  for (const key of ['enabled', 'workerEnabled']) {
    if (typeof result[key] !== 'boolean') throw new Error(`priceAlertsOpts.${key} must be boolean`);
  }
  for (const key of ['pollIntervalMs', 'maxSourceAgeMs', 'coinGeckoBatchSize', 'brazeTimeoutMs', 'brazeConcurrency',
    'brazeBatchSize', 'brazeBatchWaitMs', 'brazeFailureThreshold', 'brazeRecoveryDelayMs',
    'maxReservationsPerMarket', 'maxCandidatesPerMarket', 'maxOutstandingDeliveries', 'maxEnabledRules']) {
    if (!Number.isSafeInteger(result[key]) || result[key] <= 0) {
      throw new Error(`priceAlertsOpts.${key} must be a positive integer`);
    }
  }
  if (result.coinGeckoBatchSize > 515) throw new Error('priceAlertsOpts.coinGeckoBatchSize must be <= 515');
  if (result.brazeBatchSize > MAX_BRAZE_BATCH_SIZE) throw new Error(`priceAlertsOpts.brazeBatchSize must be <= ${MAX_BRAZE_BATCH_SIZE}`);
  for (const key of ['pollIntervalMs', 'brazeTimeoutMs', 'brazeBatchWaitMs', 'brazeRecoveryDelayMs'] as const) {
    if (result[key] > MAX_TIMER_MS) throw new Error(`priceAlertsOpts.${key} must be <= ${MAX_TIMER_MS}`);
  }
  return result;
}
