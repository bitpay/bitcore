import { promisify } from 'util';
import config from '../config';
import { CoinGeckoService } from '../externalservices/coingecko';
import logger from '../lib/logger';
import { PriceAlertAnalytics } from '../lib/pricealerts/analytics';
import { PriceAlertDelivery } from '../lib/pricealerts/delivery';
import { PriceAlertWorker } from '../lib/pricealerts/worker';
import { Storage } from '../lib/storage';
import { connectPriceAlertStorage } from './connect';
import type { BrazeAnalyticsTarget } from '../lib/brazeConfig';
import type { PriceAlertBrazeTarget, PriceAlertOptions } from '../lib/pricealerts/config';

export async function startPriceAlertWorker(
  options: PriceAlertOptions, push: PriceAlertBrazeTarget, analytics?: BrazeAnalyticsTarget
): Promise<void> {
  const storage = new Storage();
  try {
    await promisify(connectPriceAlertStorage)(storage, config.storageOpts.mongoDb);
  } catch (err) {
    // Driver messages can contain a URI. Only include a numeric MongoDB error code.
    const code = Number.isSafeInteger(err?.code) ? ` (code ${err.code})` : '';
    throw new Error(`MongoDB connection or price alert index initialization failed${code}`);
  }
  const worker = new PriceAlertWorker(storage.priceAlerts, new CoinGeckoService(storage),
    new PriceAlertDelivery(options, push), options, new PriceAlertAnalytics(analytics));
  worker.start();
  logger.info('Price alert service started');
}
