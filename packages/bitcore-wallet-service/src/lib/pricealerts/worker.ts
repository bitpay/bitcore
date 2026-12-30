import { createHash, randomUUID } from 'crypto';
import { groupBy } from 'lodash';
import logger from '../logger';
import { isValidBrazeExternalUserId, normalizeBrazeDeviceId, priceAlertSetForOwner } from '../model/pricealert';
import { PriceAlertAnalytics } from './analytics';
import { BrazeCircuitBreaker } from './brazeCircuitBreaker';
import { MAX_BRAZE_BATCH_SIZE, messageData, renderedMessages } from './delivery';
import type { PriceAlertOptions } from './config';
import type { PriceAlertDelivery, PriceAlertTrigger } from './delivery';
import type { PriceAlertStorage } from './storage';
import type { CoinGeckoService } from '../../externalservices/coingecko';
import type { PriceAlertObservation, PriceAlertRegistration, PriceAlertRule } from '../model/pricealert';

const FUTURE_TOLERANCE_MS = 30000;
const MAX_SOURCE_AGE_MS = 300_000;
const PAGE_SIZE = 100;
const COINGECKO_BATCH_SIZE = 100;
const MAX_IN_FLIGHT = 4;
type Skip = (reason: string) => void;
type PollOutcome = 'error' | 'idle' | 'complete' | 'paused';
interface MarketScan {
  key: string;
  observation: PriceAlertObservation;
  start?: string;
  wrapped?: boolean;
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

function destination({ externalUserId, brazeDeviceId, rule }: Pick<PriceAlertTrigger, 'externalUserId' | 'brazeDeviceId' | 'rule'>) {
  return JSON.stringify([externalUserId, brazeDeviceId, rule.assetKey]);
}

export class PriceAlertWorker {
  private readonly inFlight = new Set<Promise<void>>();
  private deliveryFailed = false;
  private positions = new Map<string, string>();
  private readonly rejectedThisPoll = new Set<string>();
  private nextMarket = 0;
  private running = false;
  private timer: NodeJS.Timeout;
  private stopped = true;
  private readonly circuit = new BrazeCircuitBreaker();

  constructor(private storage: PriceAlertStorage, private provider: CoinGeckoService,
    private delivery: PriceAlertDelivery, private options: PriceAlertOptions,
    private analytics = new PriceAlertAnalytics()) {}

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

  private tryAnalytics(skip: Skip, action: () => void) {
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
    this.deliveryFailed = false;
    let outcome: PollOutcome;
    try {
      outcome = await this.evaluateMarkets(skip);
    } catch {
      logger.error('Price alert poll stopped after a database or preparation failure');
      outcome = 'error';
    } finally {
      await Promise.all(this.inFlight);
      this.tryAnalytics(skip, () => this.analytics.flush());
      this.rejectedThisPoll.clear();
      this.running = false;
    }
    if (Object.keys(reasons).length) logger.info('Price alert skipped evaluations: %o', reasons);
    if (this.deliveryFailed || outcome === 'error') return 'error';
    return this.circuit.paused ? 'paused' : outcome;
  }

  private get blocked() {
    return this.deliveryFailed || this.circuit.paused;
  }

  private async evaluateMarkets(skip: Skip): Promise<PollOutcome> {
    const discovered = await this.storage.markets(this.options.thresholds);
    const active = new Set(discovered.map(market => `${market.providerId}:${market.code}`));
    for (const key of this.positions.keys()) if (!active.has(key)) this.positions.delete(key);
    if (!discovered.length) return 'idle';
    // Rotate before grouping IDs so each market also gets a turn at fresh acquisition.
    const first = this.nextMarket++ % discovered.length;
    const markets = discovered.slice(first).concat(discovered.slice(0, first));
    const ids = [...new Set(markets.map(market => market.providerId))];
    const codes = [...new Set(markets.map(market => market.code))];
    const continuations: MarketScan[] = [];
    // At most two provider requests in flight. Traffic depends only on markets.
    for (let i = 0; i < ids.length; i += COINGECKO_BATCH_SIZE * 2) {
      if (this.blocked) return 'paused';
      const batches = [ids.slice(i, i + COINGECKO_BATCH_SIZE),
        ids.slice(i + COINGECKO_BATCH_SIZE, i + 2 * COINGECKO_BATCH_SIZE)].filter(batch => batch.length);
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
          if (this.blocked) return 'paused';
          const { observation, reason } = readPriceObservation(market.providerId, market.code,
            data[market.providerId], Date.now(), MAX_SOURCE_AGE_MS);
          if (reason) { skip(reason); continue; }
          if (Math.abs(observation.change24hPct) < market.minThresholdPct) { skip('below_threshold'); continue; }
          // Keep the original wrap boundary for the whole poll. Paused rules stay eligible.
          const key = `${market.providerId}:${market.code}`;
          const scan = { key, observation, start: this.positions.get(key) };
          if (await this.scanPage(scan, skip)) continuations.push(scan);
        }
      }
    }
    // Give every market its first turn before continuing with the same observations.
    while (continuations.length && !this.blocked) {
      const scan = continuations.shift();
      if (await this.scanPage(scan, skip)) continuations.push(scan);
    }
    return 'complete';
  }

  private async deliver(batch: PriceAlertTrigger[], sentAt: number, skip: Skip) {
    try {
      const outcome = await this.delivery.sendBatch(batch, sentAt, result => this.circuit.record(result));
      if (outcome === 'accepted') {
        for (const item of batch) this.tryAnalytics(skip, () => this.analytics.track(item, sentAt));
      } else if (outcome === 'rejected') {
        for (const item of batch) {
          this.rejectedThisPoll.add(item.rule._id);
          this.rejectedThisPoll.add(destination(item));
        }
        await this.storage.releaseReservations(batch);
      }
    } catch {
      this.deliveryFailed = true;
      logger.error('Price alert delivery or cooldown release failed after reservation');
    }
  }

  private async reserveForDelivery(
    rule: PriceAlertRule, registration: PriceAlertRegistration | undefined, observation: PriceAlertObservation,
    now: number, skip: Skip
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
    const key = destination(trigger);
    if (this.rejectedThisPoll.has(key)) {
      skip('already_rejected');
      return;
    }
    const reservationId = randomUUID();
    if (!await this.storage.reserve(rule, observation, now, reservationId)) {
      skip('reservation_conflict');
      return;
    }
    const reserved = { ...trigger, reservationId };
    if (this.blocked || this.rejectedThisPoll.has(key)) {
      await this.storage.releaseRules([reserved]);
      return;
    }
    let claimed: boolean;
    try {
      claimed = await this.storage.reserveDestination(registration.externalUserId, brazeDeviceId, rule.assetKey, now, reservationId);
    } catch (err) {
      // Only the rule write was acknowledged. Never clear an uncertain destination.
      await this.storage.releaseRules([reserved]);
      throw err;
    }
    if (!claimed) {
      skip('destination_cooldown');
      this.tryAnalytics(skip, () => this.analytics.track(trigger, now, 'rate_limit'));
      return;
    }
    // An earlier HTTP rejection may have released this destination while MongoDB was claiming it.
    if (this.rejectedThisPoll.has(key)) {
      await this.storage.releaseReservations([reserved]);
      return;
    }
    return reserved;
  }

  // A full page gets another turn. Interrupted grouped pages keep their previous cursor.
  private async scanPage(scan: MarketScan, skip: Skip): Promise<boolean> {
    const { key, observation, start } = scan;
    const stale = () => Date.now() - observation.observedAt > MAX_SOURCE_AGE_MS;
    if (stale()) { skip('stale_during_scan'); return false; }
    const rules = await this.storage.candidates(observation, Date.now(), this.positions.get(key),
      scan.wrapped ? start : undefined, PAGE_SIZE, this.options.thresholds);
    // Probe in ID order so even a rejected probe can advance past a contiguous prefix.
    const probe = this.circuit.needsProbe;
    const groups = probe ? [rules] : Object.values(groupBy(rules, rule => JSON.stringify(messageData(rule, observation))));
    const fits = (rule: PriceAlertRule) => {
      if (renderedMessages(rule, observation, Number.MAX_SAFE_INTEGER, this.options)) return true;
      skip('oversized_payload');
      return false;
    };
    for (const group of groups) {
      if (!probe && !fits(group[0])) continue;
      let index = 0;
      while (index < group.length) {
        if (this.inFlight.size >= MAX_IN_FLIGHT) await Promise.race(this.inFlight);
        if (this.blocked || stale()) return false;
        const candidates = group.slice(index, index + MAX_BRAZE_BATCH_SIZE);
        const registrations = await this.storage.registrationsForRules(candidates);
        const bySet = new Map(registrations.map(reg => [priceAlertSetForOwner(reg._id), reg]));
        const batch: PriceAlertTrigger[] = [];
        try {
          for (const rule of candidates) {
            if (this.blocked || stale()) break;
            index++;
            if (probe && !fits(rule)) continue;
            const trigger = await this.reserveForDelivery(rule, bySet.get(rule.alertSetId), observation, Date.now(), skip);
            if (trigger) batch.push(trigger);
            if (probe && trigger) break;
          }
        } catch (err) {
          if (batch.length) await this.storage.releaseReservations(batch);
          throw err;
        }
        if (this.blocked || stale()) {
          if (stale()) skip('stale_during_scan');
          if (batch.length) await this.storage.releaseReservations(batch);
          return false;
        }
        if (!batch.length) continue;
        const job = this.deliver(batch, Date.now(), skip).finally(() => this.inFlight.delete(job));
        this.inFlight.add(job);
        if (probe) {
          await job;
          this.positions.set(key, batch[0].rule._id);
          return !this.blocked;
        }
      }
    }
    if (rules.length === PAGE_SIZE) {
      this.positions.set(key, rules[rules.length - 1]._id);
      return true;
    }
    this.positions.delete(key);
    if (!start || scan.wrapped) return false;
    scan.wrapped = true;
    return true;
  }
}
