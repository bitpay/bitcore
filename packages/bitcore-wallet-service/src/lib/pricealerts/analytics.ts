import request from 'request';
import logger from '../logger';
import type { BrazeAnalyticsTarget } from './config';
import type { PriceAlertTrigger } from './delivery';

const EVENT = 'BitPay App - Price Alert Triggered';
const BATCH_SIZE = 75; // Braze /users/track event limit
const MAX_PENDING = 2000;

type SuppressionReason = 'push_off' | 'price_alerts_off' | 'rate_limit';

interface BrazeEvent {
  name: string;
  external_id: string;
  time: string;
  _update_existing_only: true;
  properties: Record<string, unknown>;
}

// Keep a bounded, best-effort queue. A slow analytics endpoint must never
// hold up delivery, consume a new reservation or retry a push.
export class PriceAlertAnalytics {
  request = request;
  private pending: BrazeEvent[] = [];
  private sending = false;
  private dropped = 0;

  constructor(private target?: BrazeAnalyticsTarget) {}

  track({ rule, observation, externalUserId }: Pick<PriceAlertTrigger, 'rule' | 'observation' | 'externalUserId'>,
    at: number, reason?: SuppressionReason) {
    const properties = {
      coin: rule.coin || rule.symbol.toLowerCase(),
      threshold_pct: rule.thresholdPct,
      direction: observation.change24hPct < 0 ? 'down' : 'up',
      pct_change: observation.change24hPct,
      suppressed: !!reason,
      ...(reason && { suppression_reason: reason })
    };
    if (!this.target) {
      logger.info('%s: %o', EVENT, properties);
      return;
    }
    if (this.pending.length >= MAX_PENDING) {
      this.dropped++;
      return;
    }
    this.pending.push({
      name: EVENT,
      external_id: externalUserId,
      time: new Date(at).toISOString(),
      _update_existing_only: true,
      properties
    });
    if (this.pending.length >= BATCH_SIZE) this.flush();
  }

  flush() {
    if (!this.target || this.sending || !this.pending.length) return;
    this.sending = true;
    const events = this.pending.splice(0, BATCH_SIZE);
    const done = (err, response?, body?) => {
      const data = body ?? response?.body;
      const status = response?.statusCode;
      const errorCount = Array.isArray(data?.errors) ? data.errors.length : 0;
      // A successful response can include per-event failures. Never replay a
      // partially accepted batch or log payloads that could contain user IDs.
      if (err || !(status >= 200 && status < 300) || data?.message !== 'success' || errorCount ||
          (data.events_processed != null && data.events_processed !== events.length)) {
        logger.warn('Braze price alert analytics batch failed or incomplete: %o', { status, count: events.length, errorCount });
      }
      if (this.dropped) {
        logger.warn('Dropped %d price alert events while analytics was backlogged', this.dropped);
        this.dropped = 0;
      }
      this.sending = false;
      this.flush();
    };
    try {
      this.request({
        method: 'POST', url: this.target.usersTrackUrl,
        headers: { 'Content-Type': 'application/json', Authorization: this.target.authorization },
        json: true, body: { events }, timeout: 5000, followRedirect: false
      }, done);
    } catch (err) {
      done(err);
    }
  }
}
