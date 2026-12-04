#!/usr/bin/env node
import config from '../config';
import logger from '../lib/logger';
import { priceAlertOptions, validatePriceAlertBrazeSettings } from '../lib/pricealerts/config';

async function start() {
  const options = priceAlertOptions(config.priceAlertsOpts);
  if (!options.enabled || !options.workerEnabled) {
    logger.info('Price alert worker disabled; staying idle');
    // start.sh tracks this PID even when delivery is switched off.
    setInterval(() => {}, options.pollIntervalMs);
    return;
  }

  const braze = validatePriceAlertBrazeSettings(config.pushNotificationsOpts, options);
  const { startPriceAlertWorker } = await import('./run');
  await startPriceAlertWorker(options, braze);
}

start().catch(err => {
  logger.error('Price alert service cannot start: %s', err.message);
  process.exit(1);
});
