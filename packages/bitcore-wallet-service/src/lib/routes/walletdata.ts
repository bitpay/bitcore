import express from 'express';
import {
  parseAddressesQuery,
  parseBalanceAtTimeRequest,
  parseBalanceQuery,
  parseBroadcastRawTx,
  parseCreateAddress,
  parseLegacyAddressesQuery,
  parseLegacyCreateAddress,
  parseSendMaxInfoQuery,
  parseTxCoinsQuery,
  parseUtxosQuery
} from '../validators';
import type * as Types from '../../types/expressapp';

interface RouteContext {
  getServerWithAuth: Types.GetServerWithAuthFn;
  logDeprecated: Types.LogDeprecatedFn;
  returnError: Types.ReturnErrorFn;
}

export function registerWalletDataRoutes(router: express.Router, context: RouteContext) {
  const { getServerWithAuth, logDeprecated, returnError } = context;

  router.post('/v1/addresses/', (req, res) => {
    logDeprecated(req);
    getServerWithAuth(req, res, server => {
      server.createAddress(
        {
          ignoreMaxGap: true
        },
        (err, address) => {
          if (err) return returnError(err, res, req);
          res.json(address);
        }
      );
    });
  });

  router.post('/v2/addresses/', (req, res) => {
    logDeprecated(req);
    getServerWithAuth(req, res, server => {
      server.createAddress(
        {
          ignoreMaxGap: true
        },
        (err, address) => {
          if (err) return returnError(err, res, req);
          res.json(address);
        }
      );
    });
  });

  router.post('/v3/addresses/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseLegacyCreateAddress(req.body);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.createAddress(parsed.data, (err, address) => {
        if (err) return returnError(err, res, req);
        res.json(address);
      });
    });
  });

  router.post('/v4/addresses/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseCreateAddress(req.body);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.createAddress(parsed.data, (err, address) => {
        if (err) return returnError(err, res, req);
        res.json(address);
      });
    });
  });

  function getAddresses(req: express.Request, res: express.Response, parse: typeof parseAddressesQuery) {
    getServerWithAuth(req, res, server => {
      const parsed = parse(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getAddresses(parsed.data, (err, addresses) => {
        if (err) return returnError(err, res, req);
        res.json(addresses);
      });
    });
  }

  router.get('/v1/addresses/', (req, res) => {
    logDeprecated(req);
    getAddresses(req, res, parseLegacyAddressesQuery);
  });

  router.get('/v2/addresses/', (req, res) => getAddresses(req, res, parseAddressesQuery));

  router.get('/v1/balance/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseBalanceQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getBalance(parsed.data, (err, balance) => {
        if (err) return returnError(err, res, req);
        res.json(balance);
      });
    });
  });

  router.get('/v1/balance/:time/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseBalanceAtTimeRequest(req.query, req.params.time);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getBalanceAtTime(parsed.data, (err, balance) => {
        if (err) return returnError(err, res, req);
        res.json(balance);
      });
    });
  });

  router.get('/v1/sendmaxinfo/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseSendMaxInfoQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getSendMaxInfo(parsed.data, (err, info) => {
        if (err) return returnError(err, res, req);
        res.json(info);
      });
    });
  });

  router.get('/v1/utxos/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseUtxosQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getUtxos(parsed.data, (err, utxos) => {
        if (err) return returnError(err, res, req);
        res.json(utxos);
      });
    });
  });

  router.get('/v1/txcoins/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseTxCoinsQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getCoinsForTx(parsed.data, (err, coins) => {
        if (err) return returnError(err, res, req);
        res.json(coins);
      });
    });
  });

  router.post('/v1/broadcast_raw/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseBroadcastRawTx(req.body);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.broadcastRawTx(parsed.data, (err, txid) => {
        if (err) return returnError(err, res, req);
        res.json(txid);
        res.end();
      });
    });
  });
}
