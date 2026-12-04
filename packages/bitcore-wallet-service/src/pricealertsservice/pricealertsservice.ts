#!/usr/bin/env node
import config from '../config';
import logger from '../lib/logger';
import {
  priceAlertAnalyticsTarget, priceAlertOptions, validatePriceAlertBrazeSettings, validatePriceAlertCoinGeckoSettings
} from '../lib/pricealerts/config';

async function start() {
  const options = priceAlertOptions(config.priceAlertsOpts);
  if (!options.enabled || !options.workerEnabled) {
    logger.info('Price alert worker disabled; staying idle');
    // start.sh tracks this PID even when delivery is switched off.
    setInterval(() => {}, options.pollIntervalMs);
    return;
  }

  const braze = validatePriceAlertBrazeSettings(config.pushNotificationsOpts, options);
  validatePriceAlertCoinGeckoSettings(config.coinGecko);
  const analytics = priceAlertAnalyticsTarget(config.braze);
  if (!analytics && (config.braze?.bwsTrackEventApi || config.braze?.bwsTrackEventApiKey)) {
    logger.warn('Check braze.bwsTrackEventApi and braze.bwsTrackEventApiKey. Price alert events will only be logged locally.');
  }
  const { startPriceAlertWorker } = await import('./run.js');
  await startPriceAlertWorker(options, braze, analytics);
}

start().catch(err => {
  logger.error('Price alert service cannot start: %s', err.message);
  process.exit(1);
});
