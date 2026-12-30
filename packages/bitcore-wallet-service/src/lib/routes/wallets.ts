import * as async from 'async';
import express from 'express';
import { Common } from '../common';
import { ClientError } from '../errors/clienterror';
import logger from '../logger';
import { WalletService } from '../server';
import {
  parseAddAccess,
  parseAllWalletsStatusQuery,
  parseCopayerStatusQuery,
  parseCreateWallet,
  parseFlagsQuery,
  parseJoinWallet,
  parseSavePreferences,
  parseWalletByIdentifierQuery,
  parseWalletStatusV2Query,
  parseWalletStatusV3Query
} from '../validators';
import type * as Types from '../../types/expressapp';
import type { GetStatusOpts } from '../../types/wallets';

const { Utils } = Common;

interface RouteContext {
  createWalletLimiter: Types.CreateWalletLimiterFn;
  getServer: Types.GetServerFn;
  getServerWithAuth: Types.GetServerWithAuthFn;
  getServerWithMultiAuth: Types.GetServerWithMultiAuthFn;
  logDeprecated: Types.LogDeprecatedFn;
  returnError: Types.ReturnErrorFn;
  checkNumberFormat: Types.CheckNumberFormatFn;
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
  const { createWalletLimiter, getServerWithAuth, getServerWithMultiAuth, logDeprecated, returnError, checkNumberFormat } = context;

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
    const parsed = parseAddAccess({ ...req.body, copayerId: req.params['id'] });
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
    const parsed = parseJoinWallet({ ...req.body, walletId: req.params['id'] });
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
      const query = parsed.data;
      const opts: GetStatusOpts = {
        includeExtendedInfo: query.includeExtendedInfo === '1',
        twoStep: query.twoStep === '1'
      };

      server.getStatus(opts, (err, status) => {
        if (err) return returnError(err, res, req);
        res.json(status);
      });
    });
  });

  router.get('/v3/wallets/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseWalletStatusV3Query(req.query);
      if (!parsed.success) return returnError(parsed.error, res, req);
      const query = parsed.data;
      if (!checkNumberFormat(query.numberFormat, res)) return;
      const opts: GetStatusOpts = {
        includeExtendedInfo: query.includeExtendedInfo === '1',
        twoStep: query.twoStep === '1',
        includeServerMessages: query.serverMessageArray === '1',
        tokenAddress: query.tokenAddress,
        multisigContractAddress: query.multisigContractAddress,
        network: query.network,
        numberFormat: query.numberFormat
      };

      server.getStatus(opts, (err, status) => {
        if (err) return returnError(err, res, req);
        res.json(status);
      });
    });
  });

  router.get('/v1/wallets/all/', async (req, res) => {
    let responses;
    const parsed = parseAllWalletsStatusQuery(req.query);
    if (!parsed.success) return returnError(parsed.error, res, req);
    const query = parsed.data;
    const includeExtendedInfo = query.includeExtendedInfo === '1';
    const twoStep = query.twoStep === '1';
    const silentFailure = query.silentFailure === '1';
    const includeServerMessages = query.serverMessageArray === '1';
    const numberFormat = query.numberFormat;
    if (!checkNumberFormat(numberFormat, res)) return;

    const buildOpts = (copayerId: string) => {
      const nested = query[copayerId];
      const getParam = (param: string) => query[`${copayerId}:${param}`] ||
        (typeof nested === 'object' && !Array.isArray(nested) ? nested[param] : undefined);

      const copayer = parseCopayerStatusQuery({
        tokenAddress: getParam('tokenAddress') || undefined,
        multisigContractAddress: getParam('multisigContractAddress') || null,
        network: getParam('network') || null
      });
      // Let the per-copayer catch handle silentFailure before sending a response.
      if (!copayer.success) throw copayer.error;
      const { tokenAddress: tokens, ...rest } = copayer.data;
      const options: GetStatusOpts = { includeExtendedInfo, twoStep, includeServerMessages, numberFormat, ...rest };
      return { options, tokens };
    };

    try {
      responses = await Promise.all(
        getServerWithMultiAuth(req, res, { silentFailure }).map(promise =>
          promise
            .then(
              (server: WalletService) =>
                new Promise(resolve => {
                  const { options, tokens } = buildOpts(server.copayerId);
                  if (tokens) {
                    const tokenAddresses = [null, ...(Array.isArray(tokens) ? tokens : [tokens])];
                    return async.concat(
                      tokenAddresses,
                      (tokenAddress: string | null, cb) => {
                        return server.getStatus({ ...options, tokenAddress }, (err, status) => {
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

                  return server.getStatus(options, (err, status) => {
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
      const copayers = req.body.copayers;
      if (!copayers || !Array.isArray(copayers)) {
        logger.info('Invalid request to /v1/wallets/exist - copayers should be an array');
        return res.json([]);
      }

      // a copayer that isn't an object with a string id can't exist, so it isn't looked up
      const wellFormed = copayers.filter(c => typeof c?.copayerId === 'string');
      const storage = WalletService.getStorage();
      const existing = await Promise.all<{ copayerId: string; verified: boolean }>(wellFormed.map(async c => {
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
        const parsed = parseWalletByIdentifierQuery(req.query);
        if (!parsed.success) return returnError(parsed.error, res, req);
        const query = parsed.data;
        const opts = {
          identifier: req.params['identifier'],
          walletCheck: query.walletCheck === '1' || query.walletCheck === 'true'
        };

        server.getWalletFromIdentifier(opts, (err, wallet) => {
          if (err) return returnError(err, res, req);
          if (!wallet) return res.end();

          server.walletId = wallet.id;
          const statusOpts = { includeExtendedInfo: query.includeExtendedInfo === '1' };

          server.getStatus(statusOpts, (statusErr, status) => {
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
        const query = parsed.data;
        const opts = { account: 0 };
        if (query.account) {
          opts.account = parseInt(query.account);
        }
        const flags = await server.getFlags(opts);
        res.json(flags);
      } catch (err) {
        returnError(err, res, req);
      }
    });
  });
}
