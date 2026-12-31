import * as async from 'async';
import express from 'express';
import { Common } from '../common';
import { ClientError } from '../errors/clienterror';
import logger from '../logger';
import { WalletService } from '../server';
import {
  parseAddAccess,
  parseAllWalletsStatusQuery,
  parseCreateWallet,
  parseFlagsQuery,
  parseJoinWallet,
  parseSavePreferences,
  parseWalletByIdentifierQuery,
  parseWalletStatusV2Query,
  parseWalletStatusV3Query,
  parseWalletsExist
} from '../validators';
import type * as Types from '../../types/expressapp';

const { Utils } = Common;

interface RouteContext {
  createWalletLimiter: Types.CreateWalletLimiterFn;
  getServer: Types.GetServerFn;
  getServerWithAuth: Types.GetServerWithAuthFn;
  getServerWithMultiAuth: Types.GetServerWithMultiAuthFn;
  logDeprecated: Types.LogDeprecatedFn;
  returnError: Types.ReturnErrorFn;
}

function getServerOrReturnError(req, res, context: RouteContext): WalletService | null {
  try {
    return context.getServer(req, res);
  } catch (err) {
    context.returnError(err, res, req);
    return null;
  }
}

export function registerWalletRoutes(router: express.Router, context: RouteContext) {
  const { createWalletLimiter, getServerWithAuth, getServerWithMultiAuth, logDeprecated, returnError } = context;

  router.post('/v1/wallets/', createWalletLimiter, (req, res) => {
    logDeprecated(req);
    return returnError(new ClientError('BIP45 wallet creation no longer supported'), res, req);
  });

  router.post('/v2/wallets/', createWalletLimiter, (req, res) => {
    const parsed = parseCreateWallet(req.body);
    if (!parsed.success) return returnError(parsed.error, res, req);
    const server = getServerOrReturnError(req, res, context);
    if (!server) return;

    server.createWallet(parsed.data, (err, walletId) => {
      if (err) return returnError(err, res, req);
      res.json({ walletId });
    }).catch(err => {
      if (err instanceof ClientError) return returnError(err, res, req);
      logger.error('Error creating wallet:', err);
      returnError(new Error('Internal server error'), res, req);
    });
  });

  router.put('/v1/copayers/:id/', (req, res) => {
    const parsed = parseAddAccess(req.body, req.params['id']);
    if (!parsed.success) return returnError(parsed.error, res, req);
    const server = getServerOrReturnError(req, res, context);
    if (!server) return;

    server.addAccess(parsed.data, (err, result) => {
      if (err) return returnError(err, res, req);
      res.json(result);
    });
  });

  router.post('/v1/wallets/:id/copayers/', (req, res) => {
    logDeprecated(req);
    return returnError(new ClientError('BIP45 wallet creation no longer supported'), res, req);
  });

  router.post('/v2/wallets/:id/copayers/', (req, res) => {
    const parsed = parseJoinWallet(req.body, req.params['id']);
    if (!parsed.success) return returnError(parsed.error, res, req);
    const server = getServerOrReturnError(req, res, context);
    if (!server) return;

    server.joinWallet(parsed.data, (err, result) => {
      if (err) return returnError(err, res, req);
      res.json(result);
    });
  });

  router.get('/v1/wallets/', (req, res) => {
    logDeprecated(req);
    getServerWithAuth(req, res, server => {
      server.getStatus({ includeExtendedInfo: true }, (err, status) => {
        if (err) return returnError(err, res, req);
        res.json(status);
      });
    });
  });

  router.get('/v2/wallets/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseWalletStatusV2Query(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getStatus(parsed.data, (err, status) => {
        if (err) return returnError(err, res, req);
        res.json(status);
      });
    });
  });

  router.get('/v3/wallets/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseWalletStatusV3Query(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.getStatus(parsed.data, (err, status) => {
        if (err) return returnError(err, res, req);
        res.json(status);
      });
    });
  });

  router.get('/v1/wallets/all/', async (req, res) => {
    let responses;
    const parsed = parseAllWalletsStatusQuery(req.query);
    if (!parsed.success) return returnError(parsed.error, res, req);
    const { silentFailure, forCopayer } = parsed.data;

    try {
      responses = await Promise.all(
        getServerWithMultiAuth(req, res, { silentFailure }).map(promise =>
          promise
            .then(
              (server: WalletService) =>
                new Promise(resolve => {
                  const options = forCopayer(server.copayerId);
                  if (!options.success) throw options.error;
                  if (options.data.length > 1) {
                    return async.concat(
                      options.data,
                      (opts, cb) => {
                        const { tokenAddress } = opts;
                        return server.getStatus(opts, (err, status) => {
                          const result = {
                            walletId: server.walletId,
                            tokenAddress,
                            success: true,
                            ...(err ? { success: false, message: err.message } : {}),
                            status
                          };
                          if (err && err.message) {
                            logger.error(
                              `An error occurred retrieving wallet status - id: ${server.walletId} - token address: ${tokenAddress} - err: ${err.message}`
                            );
                          }
                          cb(null, [result]);
                        });
                      },
                      (_err, result) => resolve(result)
                    );
                  }

                  return server.getStatus(options.data[0], (err, status) => {
                    return resolve([
                      {
                        walletId: server.walletId,
                        tokenAddress: null,
                        success: true,
                        ...(err ? { success: false, message: err.message } : {}),
                        status
                      }
                    ]);
                  });
                }),
              ({ message }) => Promise.resolve({ success: false, error: message })
            )
            .catch(err => {
              if (silentFailure) {
                return [];
              }
              throw err;
            })
        )
      );
    } catch (err) {
      if (res.headersSent) {
        return;
      }
      return returnError(err, res, req);
    }

    if (res.headersSent) {
      return;
    }
    return res.json(responses.flat());
  });

  router.post('/v1/wallets/exist', async (req, res) => {
    try {
      const parsed = parseWalletsExist(req.body);
      if (!parsed.success) {
        logger.info('Invalid request to /v1/wallets/exist - copayers should be an array');
        return res.json([]);
      }

      const storage = WalletService.getStorage();
      const existing = await Promise.all<{ copayerId: string; verified: boolean }>(parsed.data.map(async c => {
        const copayer = await storage.fetchCopayerLookup(c.copayerId).catch(() => null);
        if (!copayer) {
          return { copayerId: c.copayerId, verified: false };
        }
        const verified = copayer.requestPubKeys.some(pubkey => Utils.verifyMessage(c.copayerId, c.signature, pubkey.key));
        return { copayerId: c.copayerId, verified };
      }));
      return res.json(existing.filter(e => e.verified).map(e => e.copayerId));
    } catch (err) {
      return returnError(err, res, req);
    }
  });

  router.get('/v1/wallets/:identifier/', (req, res) => {
    getServerWithAuth(
      req,
      res,
      {
        onlySupportStaff: true
      },
      server => {
        const parsed = parseWalletByIdentifierQuery(req.query, req.params['identifier']);
        if (!parsed.success) return returnError(parsed.error, res, req);
        server.getWalletFromIdentifier(parsed.data.lookup, (err, wallet) => {
          if (err) return returnError(err, res, req);
          if (!wallet) return res.end();

          server.walletId = wallet.id;
          server.getStatus(parsed.data.status, (statusErr, status) => {
            if (statusErr) return returnError(statusErr, res, req);
            res.json(status);
          });
        });
      }
    );
  });

  router.get('/v1/preferences/', (req, res) => {
    getServerWithAuth(req, res, server => {
      server.getPreferences({}, (err, preferences) => {
        if (err) return returnError(err, res, req);
        res.json(preferences);
      });
    });
  });

  router.put('/v1/preferences', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseSavePreferences(req.body);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.savePreferences(parsed.data, (err, result) => {
        if (err) return returnError(err, res, req);
        res.json(result);
      });
    });
  });

  router.get('/v1/flags', (req, res) => {
    getServerWithAuth(req, res, async server => {
      try {
        const parsed = parseFlagsQuery(req.query);
        if (!parsed.success) return returnError(parsed.error, res, req);
        const flags = await server.getFlags(parsed.data);
        res.json(flags);
      } catch (err) {
        returnError(err, res, req);
      }
    });
  });
}
