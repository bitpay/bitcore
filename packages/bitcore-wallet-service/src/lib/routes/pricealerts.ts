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

export function registerPriceAlertRoutes(router: express.Router, opts) {
  // Worker timer and delivery settings are validated by the worker process.
  const settings = { ...config.priceAlertsOpts, ...opts.priceAlertsOpts };
  const options = priceAlertOptions(pick(settings, ['enabled', 'maxEnabledRules', 'thresholds']));
  const enabled: express.RequestHandler = (req, res, next) => {
    if (!options.enabled) return error.returnError(
      new ClientError('PRICE_ALERTS_DISABLED', 'Price alerts are disabled'), res, req);
    next();
  };
  // ONE instance shared by every mutation in this API process.
  const limiter = createPriceAlertLimiter(opts);
  const auth = authAppRequest();
  const handler = (method: 'register' | 'list' | 'save' | 'disable'): express.RequestHandler => async (req, res) => {
    try {
      const storage = WalletService.getStorage();
      const service = new PriceAlertService(storage.priceAlerts, new CoinGeckoService(storage), options);
      const owner = res.locals.priceAlertOwner;
      const result = method === 'register' ? await service.register(owner, req.body) :
        method === 'list' ? await service.list(owner) :
          method === 'save' ? await service.save(owner, req.query, req.body) : await service.disable(owner, req.query);
      res.json(result);
    } catch (err) {
      if (err instanceof ClientError || err instanceof PriceAlertAssetError) return error.returnError(err, res, req);
      logger.error('Price alert %s failed: %o', method, err);
      error.returnError(new Error('Internal server error'), res, req);
    }
  };
  router.put('/v1/pricealerts/registration/', enabled, limiter, auth, handler('register'));
  router.get('/v1/pricealerts/', enabled, auth, handler('list'));
  router.put('/v1/pricealerts/', enabled, limiter, auth, handler('save'));
  router.delete('/v1/pricealerts/', enabled, limiter, auth, handler('disable'));
}
