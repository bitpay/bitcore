import { brazeService } from '../braze';
import logger from '../logger';
import type { BrazeEvent } from '../braze';
import type { BrazeAnalyticsTarget } from '../brazeConfig';
import type { PriceAlertTrigger } from './delivery';

const EVENT = 'BitPay App - Price Alert Triggered';
const BATCH_SIZE = 75; // Braze /users/track event limit
const MAX_PENDING = 2000;

type SuppressionReason = 'push_off' | 'price_alerts_off' | 'rate_limit';

// Keep a bounded, best-effort queue. A slow analytics endpoint must never
// hold up delivery, consume a new reservation or retry a push.
export class PriceAlertAnalytics {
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
    if (this.pending.length >= BATCH_SIZE) void this.flush();
  }

  async flush() {
    if (!this.target || this.sending || !this.pending.length) return;
    this.sending = true;
    try {
      await brazeService.trackEvents(this.pending.splice(0, BATCH_SIZE), this.target);
    } catch {
      logger.warn('Price alert analytics batch failed');
    } finally {
      if (this.dropped) {
        logger.warn('Dropped %d price alert events while analytics was backlogged', this.dropped);
        this.dropped = 0;
      }
      this.sending = false;
      void this.flush();
    }
  }
}
