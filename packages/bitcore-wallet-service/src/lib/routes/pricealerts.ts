import express from 'express';
import { pick } from 'lodash';
import config from '../../config';
import { CoinGeckoService } from '../../externalservices/coingecko';
import { ClientError } from '../errors/clienterror';
import logger from '../logger';
import { priceAlertOptions } from '../pricealerts/config';
import { PriceAlertAssetError, PriceAlertService } from '../pricealerts/service';
import { WalletService } from '../server';
import { error } from './helpers';
import { authAppRequest } from './middleware/authAppRequest';
import { createPriceAlertLimiter } from './setup';

type Action = (service: PriceAlertService, owner: string, req: express.Request) => Promise<unknown>;

export function registerPriceAlertRoutes(router: express.Router, opts) {
  const options = priceAlertOptions({
    ...pick(config.priceAlertsOpts, ['enabled', 'maxEnabledRules', 'thresholds']),
    ...pick(opts.priceAlertsOpts, ['enabled', 'maxEnabledRules'])
  });
  const enabled: express.RequestHandler = (req, res, next) => {
    if (!options.enabled) return error.returnError(
      new ClientError('PRICE_ALERTS_DISABLED', 'Price alerts are disabled'), res, req);
    next();
  };
  // ONE instance shared by every mutation in this API process.
  const limiter = createPriceAlertLimiter(opts);
  const auth = authAppRequest();
  const handler = (action: Action): express.RequestHandler => async (req, res) => {
    try {
      const storage = WalletService.getStorage();
      const service = new PriceAlertService(storage.priceAlerts, new CoinGeckoService(storage), options);
      res.json(await action(service, res.locals.priceAlertOwner, req));
    } catch (err) {
      if (err instanceof ClientError || err instanceof PriceAlertAssetError) return error.returnError(err, res, req);
      logger.error('Price alert %s failed: %o', req.method, err);
      error.returnError(new Error('Internal server error'), res, req);
    }
  };
  router.put('/v1/pricealerts/registration/', enabled, limiter, auth,
    handler((service, owner, req) => service.register(owner, req.body)));
  router.get('/v1/pricealerts/', enabled, auth, handler((service, owner) => service.list(owner)));
  router.put('/v1/pricealerts/', enabled, limiter, auth,
    handler((service, owner, req) => service.save(owner, req.query, req.body)));
  router.delete('/v1/pricealerts/', enabled, limiter, auth,
    handler((service, owner, req) => service.disable(owner, req.query)));
}
