import express from 'express';
import { WalletService } from '../server';
import { Stats } from '../stats';
import {
  parseClearCacheQuery,
  parseEditTxNote,
  parseStartScan,
  parseStatsQuery,
  parseTxNoteRef,
  parseTxNotesQuery
} from '../validators';
import type * as Types from '../../types/expressapp';

interface RouteContext {
  getServerWithAuth: Types.GetServerWithAuthFn;
  setPublicCache: (res: express.Response, seconds: number) => void;
  returnError: Types.ReturnErrorFn;
}

const ONE_MINUTE = 60;

export function registerMaintenanceRoutes(router: express.Router, context: RouteContext) {
  const { getServerWithAuth, setPublicCache, returnError } = context;

  router.post('/v1/addresses/scan/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseStartScan(req.body, server.copayerIsSupportStaff);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.startScan(parsed.data, (err, started) => {
        if (err) return returnError(err, res, req);
        res.json(started);
        res.end();
      });
    });
  });

  router.get('/v1/stats/', (req, res) => {
    const parsed = parseStatsQuery(req.query);
    if (!parsed.success) return returnError(parsed.error, res, req);

    setPublicCache(res, 1 * ONE_MINUTE);
    const stats = new Stats(parsed.data);
    stats.run((err, data) => {
      if (err) return returnError(err, res, req);
      res.json(data);
      res.end();
    });
  });

  router.get('/v1/version/', (req, res) => {
    setPublicCache(res, 1 * ONE_MINUTE);
    res.json({
      serviceVersion: WalletService.getServiceVersion()
    });
    res.end();
  });

  router.get('/v1/txnotes/:txid', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseTxNoteRef({ txid: req.params['txid'] });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getTxNote(parsed.data, (err, note) => {
        if (err) return returnError(err, res, req);
        res.json(note);
      });
    });
  });

  router.put('/v1/txnotes/:txid/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseEditTxNote(req.body, req.params['txid']);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.editTxNote(parsed.data, (err, note) => {
        if (err) return returnError(err, res, req);
        res.json(note);
      });
    });
  });

  router.get('/v1/txnotes/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseTxNotesQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);

      server.getTxNotes(parsed.data, (err, notes) => {
        if (err) return returnError(err, res, req);
        res.json(notes);
      });
    });
  });

  router.post('/v1/clearcache/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseClearCacheQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);

      server
        .clearWalletCache(parsed.data)
        .then(val => {
          if (val) {
            res.sendStatus(200);
          } else {
            res.sendStatus(500);
          }
        })
        .catch(err => returnError(err, res, req));
    });
  });
}
