import { createHash } from 'crypto';
import request from 'request';
import logger from '../logger';
import { isValidBrazeExternalUserId, normalizeBrazeDeviceId } from '../model/pricealert';
import { MAX_BRAZE_BATCH_SIZE } from './config';
import type { PriceAlertBrazeTarget, PriceAlertOptions } from './config';
import type { PriceAlertObservation, PriceAlertRule } from '../model/pricealert';
import type { IncomingHttpHeaders } from 'http';

export interface PriceAlertTrigger {
  reservationId: string;
  rule: PriceAlertRule;
  observation: PriceAlertObservation;
  externalUserId: string;
  brazeDeviceId: string;
}

// All fields shared by the push text, deep link and metadata, except the actual send time.
function messageData({ rule, observation }: PriceAlertTrigger) {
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

export function priceAlertMessage(input: PriceAlertTrigger | PriceAlertTrigger[], sentAt: number) {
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
  const extra = { ...messageData(batch[0]), sentAt };
  const title = `Price Alert: ${extra.name}`;
  const body = `${guard}${extra.name} has moved ${extra.thresholdPct}%. View the latest price.`;
  // The app's link handler receives the URI independently of Braze's extra object.
  const query = new URLSearchParams({
    currencyAbbreviation: extra.currencyAbbreviation,
    ...(extra.chain ? { chain: extra.chain, tokenAddress: extra.tokenAddress } : {}),
    notification_type: extra.notification_type, code: extra.code,
    thresholdPct: String(extra.thresholdPct), direction: extra.direction, sentAt: String(extra.sentAt)
  });
  const custom_uri = `bitpay://exchange-rate?${query.toString()}`;
  return {
    apple_push: { alert: { title, body }, extra, custom_uri },
    android_push: { alert: body, title, extra, custom_uri }
  };
}

export interface BrazePushOutcome {
  accepted: boolean;
  status?: number;
  networkError: boolean;
  headers?: IncomingHttpHeaders;
}

type OnAccepted = (batch: PriceAlertTrigger[], sentAt: number) => void;
type OnOutcome = (outcome: BrazePushOutcome) => void;
type ReleaseReservations = (batch: PriceAlertTrigger[]) => Promise<void>;
type DeliveryResult = 'accepted' | 'rejected' | 'unknown';

// Only explicit request rejections permit another attempt. A timeout or gateway
// failure can arrive after Braze queued the notification.
const REJECTION_STATUSES = new Set([400, 401, 403, 404, 413, 415, 429]);

interface DeliveryBatch {
  key: string;
  recipients: PriceAlertTrigger[];
}

// One sequential producer per poll. Count recipients for backpressure and requests for concurrency.
export class PriceAlertDeliveryPool {
  // A partial batch can accept matches both before and after it enters the queue.
  private readonly fillable = new Map<string, DeliveryBatch>();
  private readonly pending = new Set<DeliveryBatch>();
  private readonly ready: DeliveryBatch[] = [];
  private flushTimer?: NodeJS.Timeout;
  private outstanding = 0;
  private activeRequests = 0;
  private wake?: () => void;
  private deliveryFailed = false;
  private releaseUnsent?: ReleaseReservations;

  get failed() { return this.deliveryFailed; }

  constructor(private options: PriceAlertOptions, private deliver: (batch: PriceAlertTrigger[]) => Promise<void>) {}

  private async waitBelow(limit: number) {
    while (this.outstanding >= limit) await new Promise<void>(resolve => { this.wake = resolve; });
  }

  async waitForCapacity() {
    await this.waitBelow(this.options.maxOutstandingDeliveries);
    return this.options.maxOutstandingDeliveries - this.outstanding;
  }

  drain() {
    this.flush();
    return this.waitBelow(1);
  }

  // This pool lives for one poll. Switch it to cleanup before an in-flight
  // request can free a slot, including for reservations still awaiting MongoDB.
  cancelPending(release: ReleaseReservations) {
    if (this.releaseUnsent) return;
    this.releaseUnsent = release;
    this.flush();
  }

  enqueue(reservations: PriceAlertTrigger[]) {
    if (this.outstanding + reservations.length > this.options.maxOutstandingDeliveries) {
      throw new Error('Price alert delivery capacity exceeded');
    }
    for (const item of reservations) {
      if (!normalizeBrazeDeviceId(item.brazeDeviceId) || !isValidBrazeExternalUserId(item.externalUserId)) continue;
      const key = JSON.stringify(messageData(item));
      let batch = this.fillable.get(key);
      if (!batch) {
        batch = { key, recipients: [] };
        this.fillable.set(key, batch);
        this.pending.add(batch);
      }
      batch.recipients.push(item);
      if (batch.recipients.length === this.options.brazeBatchSize) {
        this.stopFilling(batch);
        // Already queued batches retain their position.
        if (this.pending.delete(batch)) this.ready.push(batch);
      }
      this.outstanding++;
    }
    // Never wait for more recipients when the producer is out of slots.
    if (this.releaseUnsent || !this.pending.size || this.outstanding === this.options.maxOutstandingDeliveries) return this.flush();
    // One deadline for all partial groups. Later arrivals cannot postpone it.
    this.flushTimer ??= setTimeout(() => this.flush(), this.options.brazeBatchWaitMs);
    this.pump();
  }

  private stopFilling(batch: DeliveryBatch) {
    // A full batch may have a newer partial batch with the same key.
    if (this.fillable.get(batch.key) === batch) this.fillable.delete(batch.key);
  }

  private flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    for (const batch of this.pending) this.ready.push(batch);
    this.pending.clear();
    this.pump();
  }

  private takeRecipients() {
    const batch = this.ready.shift();
    this.stopFilling(batch);
    return batch.recipients;
  }

  private pump() {
    while (this.activeRequests < this.options.brazeConcurrency && this.ready.length) {
      const recipients = this.takeRecipients();
      if (this.releaseUnsent) {
        // Cleanup can combine different messages in one bounded MongoDB update.
        while (this.ready.length && recipients.length + this.ready[0].recipients.length <= MAX_BRAZE_BATCH_SIZE) {
          recipients.push(...this.takeRecipients());
        }
      }
      this.activeRequests++;
      void this.run(recipients);
    }
  }

  private async run(batch: PriceAlertTrigger[]) {
    try {
      if (this.releaseUnsent) await this.releaseUnsent(batch);
      else await this.deliver(batch);
    } catch {
      this.deliveryFailed = true;
      logger.error('Price alert delivery or cooldown release failed after reservation');
    } finally {
      this.outstanding -= batch.length;
      this.activeRequests--;
      this.wake?.();
      this.wake = undefined;
      this.pump();
    }
  }
}

export class PriceAlertDelivery {
  request = request;

  constructor(private options: PriceAlertOptions, private braze: PriceAlertBrazeTarget) {}

  createPool(onAccepted?: OnAccepted, onOutcome?: OnOutcome, onRejected?: ReleaseReservations) {
    return new PriceAlertDeliveryPool(this.options, async batch => {
      const sentAt = Date.now();
      const result = await this.sendBatch(batch, sentAt, onOutcome);
      if (result === 'accepted') onAccepted?.(batch, sentAt);
      if (result === 'rejected') await onRejected?.(batch);
    });
  }

  async send(reservations: PriceAlertTrigger[], onAccepted?: OnAccepted) {
    const pool = this.createPool(onAccepted);
    let index = 0;
    while (index < reservations.length) {
      const available = await pool.waitForCapacity();
      pool.enqueue(reservations.slice(index, index + available));
      index += available;
    }
    await pool.drain();
  }

  private sendBatch(batch: PriceAlertTrigger[], sentAt: number, onOutcome?: OnOutcome): Promise<DeliveryResult> {
    const messages: any = priceAlertMessage(batch, sentAt);
    if (!messages) return Promise.resolve('unknown');
    if (this.options.appleMessageVariationId) messages.apple_push.message_variation_id = this.options.appleMessageVariationId;
    if (this.options.androidMessageVariationId) messages.android_push.message_variation_id = this.options.androidMessageVariationId;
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
          method: 'POST', json: true, timeout: this.options.brazeTimeoutMs,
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
