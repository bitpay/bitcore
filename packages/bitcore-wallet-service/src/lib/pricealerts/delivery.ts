import { createHash } from 'crypto';
import request from 'request';
import logger from '../logger';
import { isValidBrazeExternalUserId, normalizeBrazeDeviceId } from '../model/pricealert';
import { PRICE_ALERT_DEFAULTS } from './config';
import type { PriceAlertBrazeTarget, PriceAlertOptions } from './config';
import type { PriceAlertObservation, PriceAlertRule } from '../model/pricealert';
import type { IncomingHttpHeaders } from 'http';

export const MAX_BRAZE_BATCH_SIZE = 50;
const BRAZE_TIMEOUT_MS = 10_000;
const MAX_RENDERED_BYTES = 3800;

export interface PriceAlertTrigger {
  reservationId: string;
  rule: PriceAlertRule;
  observation: PriceAlertObservation;
  externalUserId: string;
  brazeDeviceId: string;
}

// All fields shared by the push text, deep link and metadata, except the actual send time.
export function messageData(rule: PriceAlertRule, observation: PriceAlertObservation) {
  // Provider metadata is text. Never allow it to introduce additional Liquid tags.
  const name = rule.name.replace(/{(?=[{%])/g, '');
  const symbol = rule.symbol.replace(/{(?=[{%])/g, '');
  const routing = {
    currencyAbbreviation: rule.coin || symbol.toLowerCase(),
    ...(rule.chain ? { chain: rule.chain, tokenAddress: rule.tokenAddress } : {})
  };
  return {
    notification_type: 'price_alert', assetKey: rule.assetKey, ...routing,
    name, symbol, thresholdPct: rule.thresholdPct,
    change24hPct: observation.change24hPct, direction: observation.change24hPct < 0 ? 'down' : 'up',
    code: rule.code, price: observation.price, observedAt: observation.observedAt,
    observationId: observation.id
  };
}

// Measure the serialized platform content before adding the non-emitting Liquid guard.
export function renderedMessages(rule: PriceAlertRule, observation: PriceAlertObservation, sentAt: number, options: PriceAlertOptions) {
  const data = messageData(rule, observation);
  // The app's link handler receives the URI independently of Braze's extra object.
  const query = new URLSearchParams({
    currencyAbbreviation: data.currencyAbbreviation,
    ...(data.chain ? { chain: data.chain, tokenAddress: data.tokenAddress } : {}),
    notification_type: data.notification_type, code: data.code,
    thresholdPct: String(data.thresholdPct), direction: data.direction, sentAt: String(sentAt)
  });
  const custom_uri = `bitpay://exchange-rate?${query.toString()}`;
  const build = (name: string) => {
    const extra = { ...data, name, sentAt };
    const title = `Price Alert: ${name}`;
    const body = `${name} has moved ${data.thresholdPct}%. View the latest price.`;
    const messages = {
      apple_push: { alert: { title, body }, extra, custom_uri, message_variation_id: options.appleMessageVariationId || undefined },
      android_push: { alert: body, title, extra, custom_uri, message_variation_id: options.androidMessageVariationId || undefined }
    };
    const fits = Object.values(messages).every(push =>
      Buffer.byteLength(JSON.stringify({ ...push, campaign_id: options.campaignId || undefined })) <= MAX_RENDERED_BYTES);
    return fits ? messages : undefined;
  };
  return build(data.name) ?? build([...data.name].slice(0, 64).join(''));
}

export function priceAlertMessage(input: PriceAlertTrigger | PriceAlertTrigger[], sentAt: number, options = PRICE_ALERT_DEFAULTS) {
  const batch = Array.isArray(input) ? input : [input];
  if (!batch.length || batch.length > MAX_BRAZE_BATCH_SIZE) return;
  const pairs: string[] = [];
  for (const { externalUserId, brazeDeviceId } of batch) {
    const device = normalizeBrazeDeviceId(brazeDeviceId);
    if (!device || !isValidBrazeExternalUserId(externalUserId)) return;
    // The profile is case sensitive. The suffix is always a fixed-width, lowercase UUID.
    pairs.push(createHash('sha256').update(externalUserId + ':' + device).digest('hex'));
  }
  // Braze renders once per eligible device. Only exact profile/device pairs may pass.
  const guard = '{% assign alert_user = {{${user_id}}} %}' +
    '{% assign alert_device = {{targeted_device.${id}}} | downcase %}' +
    "{% assign alert_pair = alert_user | append: ':' | append: alert_device | sha2 %}" +
    `{% assign alert_targets = '${pairs.join(',')}' | split: ',' %}` +
    "{% unless alert_targets contains alert_pair %}{% abort_message('Price alert destination mismatch') %}{% endunless %}";
  const messages = renderedMessages(batch[0].rule, batch[0].observation, sentAt, options);
  if (!messages) return;
  messages.apple_push.alert.body = guard + messages.apple_push.alert.body;
  messages.android_push.alert = guard + messages.android_push.alert;
  return messages;
}

export interface BrazePushOutcome {
  accepted: boolean;
  status?: number;
  networkError: boolean;
  headers?: IncomingHttpHeaders;
}

type OnOutcome = (outcome: BrazePushOutcome) => void;
type DeliveryResult = 'accepted' | 'rejected' | 'unknown';

// Only explicit request rejections permit another attempt. A timeout or gateway
// failure can arrive after Braze queued the notification.
const REJECTION_STATUSES = new Set([400, 401, 403, 404, 413, 415, 429]);

export class PriceAlertDelivery {
  request = request;

  constructor(private options: PriceAlertOptions, private braze: PriceAlertBrazeTarget) {}

  sendBatch(batch: PriceAlertTrigger[], sentAt = Date.now(), onOutcome?: OnOutcome): Promise<DeliveryResult> {
    const messages = priceAlertMessage(batch, sentAt, this.options);
    if (!messages) return Promise.resolve('rejected');
    const body = {
      external_user_ids: [...new Set(batch.map(item => item.externalUserId))], messages,
      ...(this.options.campaignId ? { campaign_id: this.options.campaignId } : {})
    };
    return new Promise(resolve => {
      const done = (err, response?, responseBody?) => {
        const data = responseBody ?? response?.body;
        const status = response?.statusCode;
        const accepted = !err && status >= 200 && status < 300 && data?.message === 'success';
        const rejected = !err && REJECTION_STATUSES.has(status) && data?.message !== 'success' && !data?.dispatch_id;
        const outcome = accepted ? 'accepted' : rejected ? 'rejected' : 'unknown';
        onOutcome?.({ accepted, status, networkError: !!err, headers: response?.headers });
        logger.info('Price alert Braze outcome: %o', {
          outcome,
          status, recipients: batch.length, dispatchId: data?.dispatch_id,
          errorCount: Array.isArray(data?.errors) ? data.errors.length : 0,
          // Provider diagnostics can echo the template and destination hashes.
          error: err?.code
        });
        resolve(outcome);
      };
      try {
        this.request({
          url: this.braze.messagesSendUrl,
          method: 'POST', json: true, timeout: BRAZE_TIMEOUT_MS,
          // Prevent redirect handling from issuing another delivery request.
          followRedirect: false,
          headers: { 'Content-Type': 'application/json', Authorization: this.braze.authorization },
          body
        }, done);
      } catch (err) {
        done(err);
      }
    });
  }
}
