import express from 'express';
import { parseAdvertRef, parseAdvertsByCountry, parseAdvertsQuery, parseCreateAdvert } from '../validators';
import type * as Types from '../../types/expressapp';

interface RouteContext {
  getServer: Types.GetServerFn;
  getServerWithAuth: Types.GetServerWithAuthFn;
  setPublicCache: (res: express.Response, seconds: number) => void;
  returnError: Types.ReturnErrorFn;
}

export function registerAdvertisementRoutes(router: express.Router, context: RouteContext) {
  const { getServer, getServerWithAuth, setPublicCache, returnError } = context;
  const ONE_MINUTE = 60;

  router.post('/v1/advertisements/', (req, res) => {
    getServerWithAuth(
      req,
      res,
      {
        onlyMarketingStaff: true
      },
      server => {
        const parsed = parseCreateAdvert(req.body);
        if (!parsed.success) return returnError(parsed.error, res, req);
        server.createAdvert(parsed.data, (err, advert) => {
          if (err) {
            return returnError(err, res, req);
          }
          if (advert) res.json(advert);
        });
      }
    );
  });

  router.get('/v1/advertisements/', (req, res) => {
    const parsed = parseAdvertsQuery(req.query);
    if (!parsed.success) return returnError(parsed.error, res, req);

    let server;
    try {
      server = getServer(req, res);
    } catch (ex) {
      return returnError(ex, res, req);
    }

    if (parsed.data.testing) {
      server.getTestingAdverts({}, (err, ads) => {
        if (err) return returnError(err, res, req);
        res.json(ads);
      });
      return;
    }

    setPublicCache(res, 5 * ONE_MINUTE);
    // getAdverts never uses its 'opts' arg
    // sending {} maintains the service contract while ensuring no un-validated options are passed
    server.getAdverts({}, (err, ads) => {
      if (err) return returnError(err, res, req);
      res.json(ads);
    });
  });

  router.get('/v1/advertisements/:adId/', (req, res) => {
    const parsed = parseAdvertRef({ adId: req.params['adId'] });
    if (!parsed.success) return returnError(parsed.error, res, req);

    let server;
    try {
      server = getServer(req, res);
    } catch (ex) {
      return returnError(ex, res, req);
    }

    server.getAdvert(parsed.data, (err, ad) => {
      if (err) return returnError(err, res, req);
      res.json(ad);
    });
  });

  router.get('/v1/advertisements/country/:country', (req, res) => {
    const parsed = parseAdvertsByCountry({ country: req.params['country'] });
    if (!parsed.success) return returnError(parsed.error, res, req);

    let server;
    try {
      server = getServer(req, res);
    } catch (ex) {
      return returnError(ex, res, req);
    }

    server.getAdvertsByCountry(parsed.data, (err, ads) => {
      if (err) return returnError(err, res, req);
      res.json(ads);
    });
  });

  router.post('/v1/advertisements/:adId/activate', (req, res) => {
    getServerWithAuth(
      req,
      res,
      {
        onlyMarketingStaff: true
      },
      server => {
        const parsed = parseAdvertRef({ adId: req.params['adId'] });
        if (!parsed.success) return returnError(parsed.error, res, req);
        const opts = parsed.data;
        server.activateAdvert(opts, err => {
          if (err) return returnError(err, res, req);
          res.json({ advertisementId: opts.adId, message: 'advert activated' });
        });
      }
    );
  });

  router.post('/v1/advertisements/:adId/deactivate', (req, res) => {
    getServerWithAuth(
      req,
      res,
      {
        onlyMarketingStaff: true
      },
      server => {
        const parsed = parseAdvertRef({ adId: req.params['adId'] });
        if (!parsed.success) return returnError(parsed.error, res, req);
        const opts = parsed.data;
        server.deactivateAdvert(opts, err => {
          if (err) return returnError(err, res, req);
          res.json({ advertisementId: opts.adId, message: 'advert deactivated' });
        });
      }
    );
  });

  router.delete('/v1/advertisements/:adId/', (req, res) => {
    getServerWithAuth(
      req,
      res,
      {
        onlyMarketingStaff: true
      },
      server => {
        const parsed = parseAdvertRef({ adId: req.params['adId'] });
        if (!parsed.success) return returnError(parsed.error, res, req);
        server.removeAdvert(parsed.data, (err, removedAd) => {
          if (err) return returnError(err, res, req);
          if (removedAd) {
            res.json(removedAd);
          }
        });
      }
    );
  });
}
