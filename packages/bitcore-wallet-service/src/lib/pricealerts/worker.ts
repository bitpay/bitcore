import { createHash, randomUUID } from 'crypto';
import logger from '../logger';
import { isValidBrazeExternalUserId, normalizeBrazeDeviceId, priceAlertSetForOwner } from '../model/pricealert';
import { PriceAlertAnalytics } from './analytics';
import { BrazeCircuitBreaker } from './brazeCircuitBreaker';
import type { PriceAlertOptions } from './config';
import type { PriceAlertDelivery, PriceAlertDeliveryPool, PriceAlertTrigger } from './delivery';
import type { PriceAlertStorage } from './storage';
import type { CoinGeckoService } from '../../externalservices/coingecko';
import type { PriceAlertObservation, PriceAlertRegistration, PriceAlertRule } from '../model/pricealert';

const FUTURE_TOLERANCE_MS = 30000;
type ScanOutcome = 'error' | 'stale' | 'capped' | 'complete' | 'paused';
type PollOutcome = 'error' | 'idle' | 'complete' | 'paused';
interface MarketScan {
  key: string;
  observation: PriceAlertObservation;
  start?: string;
  wrapped?: boolean;
  readAhead: number;
}

export function readPriceObservation(providerId: string, code: string, data, now: number, maxAge: number): { observation?: PriceAlertObservation; reason?: string } {
  const currency = code.toLowerCase();
  const price = data?.[currency];
  const change24hPct = data?.[`${currency}_24h_change`];
  const seconds = data?.last_updated_at;
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return { reason: 'invalid_price' };
  if (typeof change24hPct !== 'number' || !Number.isFinite(change24hPct)) return { reason: 'invalid_change' };
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || !Number.isSafeInteger(seconds * 1000)) {
    return { reason: 'invalid_timestamp' };
  }
  const observedAt = seconds * 1000;
  if (observedAt > now + FUTURE_TOLERANCE_MS) return { reason: 'future' };
  if (now - observedAt > maxAge) return { reason: 'stale' };
  const id = createHash('sha256').update(JSON.stringify([providerId, code, observedAt, price, change24hPct])).digest('hex');
  return { observation: { id, providerId, code, price, change24hPct, observedAt } };
}

export class PriceAlertWorker {
  // Each market/currency turn has separate limits on evaluations and reservations.
  pageSize = 100;
  maxReservationsPerMarket: number;
  private positions = new Map<string, string>();
  private readonly rejectedThisPoll = new Set<string>();
  private nextMarket = 0;
  private running = false;
  private timer: NodeJS.Timeout;
  private stopped = true;
  private readonly circuit: BrazeCircuitBreaker;

  constructor(private storage: PriceAlertStorage, private provider: CoinGeckoService,
    private delivery: PriceAlertDelivery, private options: PriceAlertOptions,
    private analytics = new PriceAlertAnalytics()) {
    this.maxReservationsPerMarket = options.maxReservationsPerMarket;
    this.circuit = new BrazeCircuitBreaker(options);
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    if (!this.options.enabled || !this.options.workerEnabled) logger.info('Price alert worker disabled; staying idle');
    const tick = async () => {
      const startedAt = Date.now();
      const outcome = await this.poll();
      let delay = outcome === 'complete'
        ? Math.max(0, startedAt + this.options.pollIntervalMs - Date.now())
        : this.options.pollIntervalMs;
      // A Braze pause can start while the worker drains sends after a database error.
      if (this.circuit.paused) {
        delay = outcome === 'error' ? Math.max(delay, this.circuit.delayMs) : this.circuit.delayMs;
      }
      if (!this.stopped) this.timer = setTimeout(tick, delay);
    };
    void tick();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private tryAnalytics(skip: (reason: string) => void, action: () => void) {
    try {
      action();
    } catch {
      skip('analytics_error');
    }
  }

  async poll(): Promise<PollOutcome> {
    if (this.running || !this.options.enabled || !this.options.workerEnabled) return 'idle';
    if (!this.circuit.beginPoll()) return 'paused';
    this.running = true;
    const reasons: Record<string, number> = {};
    const skip = (reason: string) => { reasons[reason] = (reasons[reason] || 0) + 1; };
    const release = (batch: PriceAlertTrigger[]) => this.storage.releaseReservations(batch);
    const pool = this.delivery.createPool((batch, sentAt) => {
      for (const item of batch) this.tryAnalytics(skip, () => this.analytics.track(item, sentAt));
    }, result => {
      this.circuit.record(result);
      if (this.circuit.paused) pool.cancelPending(release);
    }, batch => {
      // A fiat edit can move a released rule into a market we have yet to scan.
      for (const { rule } of batch) this.rejectedThisPoll.add(rule._id);
      return release(batch);
    });
    try {
      const outcome = await this.evaluateMarkets(pool, skip);
      // A final batch can open the circuit or fail to release its reservations during drain.
      await pool.drain();
      this.tryAnalytics(skip, () => this.analytics.flush());
      if (Object.keys(reasons).length) logger.info('Price alert skipped evaluations: %o', reasons);
      if (pool.failed || outcome === 'error') return 'error';
      return this.circuit.paused ? 'paused' : outcome;
    } finally {
      this.rejectedThisPoll.clear();
      this.running = false;
    }
  }

  private async evaluateMarkets(pool: PriceAlertDeliveryPool, skip: (reason: string) => void): Promise<PollOutcome> {
    try {
      const discovered = await this.storage.markets(this.options.thresholds);
      const active = new Set(discovered.map(market => `${market.providerId}:${market.code}`));
      for (const key of this.positions.keys()) if (!active.has(key)) this.positions.delete(key);
      if (!discovered.length) return 'idle';
      // Rotate before grouping IDs so each market also gets a turn at fresh acquisition.
      const first = this.nextMarket++ % discovered.length;
      const markets = discovered.slice(first).concat(discovered.slice(0, first));
      const ids = [...new Set(markets.map(market => market.providerId))];
      const codes = [...new Set(markets.map(market => market.code))];
      let continuations: MarketScan[] = [];
      // At most two provider requests in flight. Traffic depends only on markets.
      for (let i = 0; i < ids.length; i += this.options.coinGeckoBatchSize * 2) {
        if (pool.failed) return 'error';
        if (this.circuit.paused) return 'paused';
        const batches = [ids.slice(i, i + this.options.coinGeckoBatchSize),
          ids.slice(i + this.options.coinGeckoBatchSize, i + 2 * this.options.coinGeckoBatchSize)].filter(batch => batch.length);
        const results = await Promise.all(batches.map(async batch => {
          try {
            return { batch, data: await this.provider.priceAlertPrices(batch, codes) };
          } catch (err) {
            skip(err?.statusCode === 429 ? 'provider_429' : /TIME|TIMEDOUT/.test(err?.code || '') ? 'provider_timeout' : 'provider_error');
            return { batch, data: undefined };
          }
        }));
        for (const { batch, data } of results) {
          if (!data) { skip('invalid_response'); continue; }
          for (const market of markets.filter(m => batch.includes(m.providerId))) {
            const { observation, reason } = readPriceObservation(market.providerId, market.code,
              data[market.providerId], Date.now(), this.options.maxSourceAgeMs);
            if (reason) { skip(reason); continue; }
            if (Math.abs(observation.change24hPct) < market.minThresholdPct) { skip('below_threshold'); continue; }
            // Keep the original wrap boundary for the whole poll. Paused rules stay eligible.
            const key = `${market.providerId}:${market.code}`;
            const scan = { key, observation, start: this.positions.get(key), readAhead: 1 };
            const outcome = await this.scan(scan, pool, skip);
            if (outcome === 'error' || outcome === 'paused') return outcome;
            if (outcome === 'capped') continuations.push(scan);
          }
        }
      }
      // Every provider batch has had its first round. Retain one original
      // observation per capped market/currency; continuations never fetch prices.
      while (continuations.length) {
        const next: MarketScan[] = [];
        for (const scan of continuations) {
          const outcome = await this.scan(scan, pool, skip);
          if (outcome === 'error' || outcome === 'paused') return outcome;
          if (outcome === 'capped') next.push(scan);
        }
        continuations = next;
      }
      return 'complete';
    } catch (err) {
      skip('poll_error');
      logger.error('Price alert poll stopped: %o', { message: err?.message });
      return 'error';
    }
  }

  private async reserveForDelivery(
    rule: PriceAlertRule, registration: PriceAlertRegistration | undefined, observation: PriceAlertObservation,
    now: number, skip: (reason: string) => void
  ): Promise<PriceAlertTrigger | undefined> {
    if (this.rejectedThisPoll.has(rule._id)) {
      skip('already_rejected');
      return;
    }
    if (!registration || registration.alertSetId !== rule.alertSetId || !isValidBrazeExternalUserId(registration.externalUserId)) {
      skip('unregistered');
      return;
    }
    const brazeDeviceId = normalizeBrazeDeviceId(registration.brazeDeviceId);
    if (!brazeDeviceId) {
      skip('missing_device');
      return;
    }
    const trigger = { rule, observation, externalUserId: registration.externalUserId, brazeDeviceId };
    if (!registration.priceAlertsEnabled || !registration.pushEnabled) {
      skip(registration.priceAlertsEnabled ? 'push_ineligible' : 'paused');
      if (await this.storage.markSuppressed(rule, now)) {
        const reason = registration.priceAlertsEnabled ? 'push_off' : 'price_alerts_off';
        this.tryAnalytics(skip, () => this.analytics.track(trigger, now, reason));
      }
      return;
    }
    const reservationId = randomUUID();
    if (!await this.storage.reserve(rule, observation, now, reservationId)) {
      skip('reservation_conflict');
      return;
    }
    if (!await this.storage.reserveDestination(registration.externalUserId, brazeDeviceId, rule.assetKey, now, reservationId)) {
      skip('destination_cooldown');
      this.tryAnalytics(skip, () => this.analytics.track(trigger, now, 'rate_limit'));
      return;
    }
    return { ...trigger, reservationId };
  }

  private async scan(scan: MarketScan, pool: PriceAlertDeliveryPool, skip: (reason: string) => void): Promise<ScanOutcome> {
    const { key, observation, start } = scan;
    let after = this.positions.get(key);
    let remaining = this.options.maxCandidatesPerMarket;
    let reserved = 0;
    const initialBufferSize = Math.min(this.pageSize, this.maxReservationsPerMarket);
    let buffer: PriceAlertRule[] = [];
    let nextRule = 0;
    try {
      while (remaining > 0 && reserved < this.maxReservationsPerMarket) {
        const available = await pool.waitForCapacity();
        if (pool.failed) return 'error';
        if (this.circuit.paused) return 'paused';
        const pageTime = Date.now();
        if (pageTime - observation.observedAt > this.options.maxSourceAgeMs) {
          skip('stale_during_scan');
          return 'stale';
        }
        // Keep only unreserved rules across waits. MongoDB rechecks eligibility at reservation.
        if (nextRule === buffer.length) {
          const limit = Math.min(remaining, Math.max(initialBufferSize, scan.readAhead));
          buffer = await this.storage.candidates(observation, pageTime, after, scan.wrapped ? start : undefined, limit, this.options.thresholds);
          nextRule = 0;
          if (!buffer.length) {
            if (!scan.wrapped && start) { after = undefined; scan.wrapped = true; continue; }
            this.positions.delete(key);
            return 'complete';
          }
        }

        // Always reload preferences after waiting, including for partially processed batches.
        const batchSize = Math.max(Math.min(initialBufferSize, available), scan.readAhead);
        const batch = buffer.slice(nextRule, nextRule + batchSize);
        const registrations = await this.storage.registrationsForRules(batch);
        const bySet = new Map(registrations.map(registration => [priceAlertSetForOwner(registration._id), registration]));
        const reservedBeforeBatch = reserved;
        const reservationLimit = Math.min(this.maxReservationsPerMarket, reserved + available);
        for (const rule of batch) {
          if (pool.failed) return 'error';
          if (this.circuit.paused) return 'paused';
          const now = Date.now();
          if (now - observation.observedAt > this.options.maxSourceAgeMs) {
            skip('stale_during_scan');
            return 'stale';
          }
          const trigger = await this.reserveForDelivery(rule, bySet.get(rule.alertSetId), observation, now, skip);
          const probe = trigger && this.circuit.needsProbe;
          if (trigger) {
            pool.enqueue([trigger]);
            reserved++;
          }
          nextRule++;
          remaining--;
          after = rule._id;
          this.positions.set(key, after);
          if (probe) {
            // Wait for the only outstanding request, then refresh preferences and quote age.
            await pool.drain();
            break;
          }
          if (reserved >= reservationLimit) break;
        }
        // Grow through runs of skipped rules, then return to the available slot count.
        scan.readAhead = reserved === reservedBeforeBatch ? Math.min(this.pageSize, batchSize * 4) : 1;
      }
      return 'capped';
    } catch (err) {
      skip('storage_error');
      logger.error('Price alert reservations stopped for this poll: %o', { message: err?.message });
      return 'error';
    }
  }
}
