import express from 'express';
import { Common } from '../common';
import {
  parseAddressesQuery,
  parseBalanceAtTimeRequest,
  parseBalanceQuery,
  parseBroadcastRawTx,
  parseCreateAddress,
  parseLegacyCreateAddress,
  parseSendMaxInfoQuery,
  parseTxCoinsQuery,
  parseUtxosQuery
} from '../validators';
import type * as Types from '../../types/expressapp';
import type { GetAddressesOpts } from '../../types/server';
import type { GetBalanceAtTimeOpts, GetBalanceOpts, GetSendMaxInfoOpts, GetUtxosOpts } from '../../types/walletdata';

const Utils = Common.Utils;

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

  router.get('/v1/addresses/', (req, res) => {
    logDeprecated(req);
    req.query.noChange = req.query.noChange ?? '1';
    req.redirectedUrl = req.url;
    req.url = '/v2/addresses?' + Object.entries(req.query).map(([key, value]) => `${key}=${value}`).join('&');
    // `handle` re-dispatches the request through this same router without an
    // HTTP round-trip; it exists on Express's real Router at runtime but
    // isn't part of its public typed API.
    (router as any).handle(req, res);
  });

  router.get('/v2/addresses/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseAddressesQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      const query = parsed.data;
      const opts: GetAddressesOpts = {};
      if (query.limit) opts.limit = +query.limit;
      if (query.skip) opts.skip = +query.skip;
      opts.reverse = query.reverse === '1';
      if (query.addresses) {
        opts.addresses = Array.isArray(query.addresses) ? query.addresses : query.addresses.split(',');
      }
      opts.noChange = Utils.castToBool(query.noChange);

      server.getAddresses(opts, (err, addresses) => {
        if (err) return returnError(err, res, req);
        res.json(addresses);
      });
    });
  });

  router.get('/v1/balance/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseBalanceQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      const query = parsed.data;
      const opts: GetBalanceOpts = {};
      if (query.twoStep === '1') opts.twoStep = true;
      if (query.tokenAddress) opts.tokenAddress = query.tokenAddress;
      if (query.multisigContractAddress) {
        opts.multisigContractAddress = query.multisigContractAddress;
      }

      server.getBalance(opts, (err, balance) => {
        if (err) return returnError(err, res, req);
        res.json(balance);
      });
    });
  });

  router.get('/v1/balance/:time/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseBalanceAtTimeRequest({ time: req.params.time, tokenAddress: req.query.tokenAddress });
      if (!parsed.success) return returnError(parsed.error, res, req);
      const query = parsed.data;
      const opts: GetBalanceAtTimeOpts = { time: query.time };
      if (query.tokenAddress) opts.tokenAddress = query.tokenAddress;
      server.getBalanceAtTime(opts, (err, balance) => {
        if (err) return returnError(err, res, req);
        res.json(balance);
      });
    });
  });

  router.get('/v1/sendmaxinfo/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseSendMaxInfoQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      const query = parsed.data;
      const opts: GetSendMaxInfoOpts = {};
      if (query.feePerKb) opts.feePerKb = +query.feePerKb;
      // A fee level name becomes NaN, so the service falls back to 'normal', or to
      // feePerKb when one is given. Passing the name through would change the fees clients are quoted.
      if (query.feeLevel) opts.feeLevel = Number(query.feeLevel);
      if (query.txType != null) opts.txType = Number(query.txType);
      if (query.excludeUnconfirmedUtxos === '1') opts.excludeUnconfirmedUtxos = true;
      if (query.returnInputs === '1') opts.returnInputs = true;

      server.getSendMaxInfo(opts, (err, info) => {
        if (err) return returnError(err, res, req);
        res.json(info);
      });
    });
  });

  router.get('/v1/utxos/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseUtxosQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      const { addresses } = parsed.data;
      const opts: GetUtxosOpts = {};
      if (addresses) opts.addresses = [addresses];
      server.getUtxos(opts, (err, utxos) => {
        if (err) return returnError(err, res, req);
        res.json(utxos);
      });
    });
  });

  router.get('/v1/txcoins/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseTxCoinsQuery(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getCoinsForTx({ txId: parsed.data.txId }, (err, coins) => {
        if (err) return returnError(err, res, req);
        res.json(coins);
      });
    });
  });

  router.post('/v1/broadcast_raw/', (req, res) => {
    getServerWithAuth(req, res, server => {
      // Copied because the service fills in the default chain and network.
      const parsed = parseBroadcastRawTx({ ...req.body });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.broadcastRawTx(parsed.data, (err, txid) => {
        if (err) return returnError(err, res, req);
        res.json(txid);
        res.end();
      });
    });
  });
}
