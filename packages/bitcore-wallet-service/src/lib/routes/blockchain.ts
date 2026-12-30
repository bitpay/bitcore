import express from 'express';
import {
  parseEstimateGas,
  parseFeeLevelsQuery,
  parseFeeLevelsV1Query,
  parseMultisigContractInfo,
  parseMultisigInstantiationInfo,
  parseNonceRequest,
  parsePriorityFeeQuery,
  parseTokenAllowance,
  parseTokenContractInfo
} from '../validators';
import type { GetFeeLevelsOpts } from '../../types/blockchain';
import type * as Types from '../../types/expressapp';
import type { WalletService } from '../server';

interface RouteContext {
  estimateFeeLimiter: express.Handler;
  getServer: Types.GetServerFn;
  getServerWithAuth: Types.GetServerWithAuthFn;
  logDeprecated: Types.LogDeprecatedFn;
  setPublicCache: (res: express.Response, seconds: number) => void;
  returnError: Types.ReturnErrorFn;
}

type RouteHandler = (server: WalletService) => Promise<any> | any;

const ONE_MINUTE = 60;

function callbackResult<T>(fn: (cb: (err?: any, data?: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    fn((err, data) => {
      if (err) return reject(err);
      return resolve(data as T);
    });
  });
}

function getServerOrReturnError(req, res, context: RouteContext): WalletService | null {
  try {
    return context.getServer(req, res);
  } catch (err) {
    context.returnError(err, res, req);
    return null;
  }
}

function respondWithPublicServer(req, res, context: RouteContext, handler: RouteHandler) {
  const server = getServerOrReturnError(req, res, context);
  if (!server) return;

  Promise.resolve()
    .then(() => handler(server))
    .then(response => {
      res.json(response);
    })
    .catch(err => {
      context.returnError(err ?? 'unknown', res, req);
    });
}

function respondWithAuthServer(req, res, context: RouteContext, handler: RouteHandler) {
  context.getServerWithAuth(req, res, server => {
    Promise.resolve()
      .then(() => handler(server))
      .then(response => {
        res.json(response);
      })
      .catch(err => {
        context.returnError(err ?? 'unknown', res, req);
      });
  });
}

export function registerBlockchainRoutes(router: express.Router, context: RouteContext) {
  const { estimateFeeLimiter, logDeprecated, setPublicCache, returnError } = context;

  // Public routes validate before creating a server or setting the public cache header. Authenticated
  // routes validate after authentication, so a request without valid credentials gets NOT_AUTHORIZED
  // whatever its input; a parse error thrown there is sent by respondWithAuthServer.

  router.get('/v1/feelevels/', estimateFeeLimiter, (req, res) => {
    logDeprecated(req);
    const parsed = parseFeeLevelsV1Query(req.query);
    if (!parsed.success) return returnError(parsed.error, res, req);
    const query = parsed.data;
    setPublicCache(res, .5 * ONE_MINUTE);

    respondWithPublicServer(req, res, context, server =>
      callbackResult(resolve => {
        const opts: GetFeeLevelsOpts = {};
        if (query.network) opts.network = query.network;
        server.getFeeLevels(opts, resolve);
      }).then((feeLevels: any[]) => {
        for (const feeLevel of feeLevels) {
          feeLevel.feePerKB = feeLevel.feePerKb;
          delete feeLevel.feePerKb;
        }
        return feeLevels;
      })
    );
  });

  router.get('/v2/feelevels/', (req, res) => {
    const parsed = parseFeeLevelsQuery(req.query);
    if (!parsed.success) return returnError(parsed.error, res, req);
    const query = parsed.data;
    setPublicCache(res, 1 * ONE_MINUTE);

    respondWithPublicServer(req, res, context, server =>
      callbackResult(resolve => {
        const opts: GetFeeLevelsOpts = {};
        if (query.coin) opts.coin = query.coin;
        if (query.chain || query.coin) opts.chain = query.chain || query.coin;
        if (query.network) opts.network = query.network;
        if (query.txType) opts.txType = query.txType;
        server.getFeeLevels(opts, resolve);
      })
    );
  });

  router.get('/v1/priorityFee', (req, res) => {
    const parsed = parsePriorityFeeQuery(req.query);
    if (!parsed.success) return returnError(parsed.error, res, req);
    const query = parsed.data;
    setPublicCache(res, 15); // 15 second cache for priority fee

    respondWithPublicServer(req, res, context, server =>
      server.estimatePriorityFee({
        chain: query.chain,
        network: query.network,
        percentile: query.percentile ? Number(query.percentile) : undefined
      })
    );
  });

  router.post('/v3/estimateGas/', (req, res) => {
    respondWithAuthServer(req, res, context, server => {
      const parsed = parseEstimateGas(req.body);
      if (!parsed.success) throw parsed.error;
      return server.estimateGas(parsed.data);
    });
  });

  router.post('/v1/ethmultisig/', (req, res) => {
    respondWithAuthServer(req, res, context, server => {
      const parsed = parseMultisigInstantiationInfo(req.body);
      if (!parsed.success) throw parsed.error;
      return server.getMultisigContractInstantiationInfo(parsed.data);
    });
  });

  router.post('/v1/ethmultisig/info', (req, res) => {
    respondWithAuthServer(req, res, context, server => {
      const parsed = parseMultisigContractInfo(req.body);
      if (!parsed.success) throw parsed.error;
      return server.getMultisigContractInfo(parsed.data);
    });
  });

  router.post('/v1/multisig/', (req, res) => {
    respondWithAuthServer(req, res, context, server => {
      const parsed = parseMultisigInstantiationInfo(req.body);
      if (!parsed.success) throw parsed.error;
      return server.getMultisigContractInstantiationInfo(parsed.data);
    });
  });

  router.post('/v1/multisig/info', (req, res) => {
    respondWithAuthServer(req, res, context, server => {
      const parsed = parseMultisigContractInfo(req.body);
      if (!parsed.success) throw parsed.error;
      return server.getMultisigContractInfo(parsed.data);
    });
  });

  router.post('/v1/token/info', (req, res) => {
    respondWithAuthServer(req, res, context, server => {
      const parsed = parseTokenContractInfo(req.body);
      if (!parsed.success) throw parsed.error;
      return server.getTokenContractInfo(parsed.data);
    });
  });

  router.post('/v1/token/allowance', (req, res) => {
    const parsed = parseTokenAllowance(req.body);
    if (!parsed.success) return returnError(parsed.error, res, req);

    respondWithPublicServer(req, res, context, server => server.getTokenAllowance(parsed.data));
  });

  router.get('/v1/nonce/:address', (req, res) => {
    respondWithAuthServer(req, res, context, server => {
      const parsed = parseNonceRequest({
        address: req.params['address'],
        coin: req.query.coin,
        chain: req.query.chain,
        network: req.query.network
      });
      if (!parsed.success) throw parsed.error;
      const { address, coin, chain, network } = parsed.data;
      return server.getNonce({
        coin: coin || 'eth',
        chain,
        network: network || 'livenet',
        address
      });
    });
  });
}
