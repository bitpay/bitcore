import util from 'util';
import express from 'express';
import * as Types from '../../../types/expressapp';
import { Utils } from '../../common/utils';
import { ClientError } from '../../errors/clienterror';
import { Errors } from '../../errors/errordefinitions';
import logger from '../../logger';
import { Copayer } from '../../model';
import { WalletService, checkRequired } from '../../server';
import { Storage } from '../../storage';
import { error } from '../helpers';

/**
 * Respond to an error caught by an auth middleware.
 * ClientErrors are returned as-is. Anything else is logged with its stack and
 * returned as a generic INTERNAL_ERROR so internal details are not exposed to the client.
 */
export function returnAuthError(err: any, req: express.Request, res: express.Response): void {
  if (err instanceof ClientError) {
    return error.returnError(err, res, req);
  }
  logger.error(`Unexpected error in auth middleware ${req.url}: ${err?.stack || util.inspect(err)}`);
  return error.returnError(Errors.INTERNAL_ERROR, res, req);
}

export function getCredentials(req: express.Request): Types.ApiCredentials | undefined {
  const identity = req.header('x-identity');
  if (!identity) return;

  return {
    copayerId: identity,
    signature: req.header('x-signature'),
    session: req.header('x-session')
  };
};

export function getMessage(req: express.Request): string {
  return req.method.toLowerCase() + '|' + req.url + '|' + JSON.stringify(req.body);
};

async function withSession(storage: Storage, opts): Promise<Copayer | undefined> {
  if (!checkRequired(opts, ['copayerId', 'session'])) {
    return;
  }

  const copayer = await new Promise<Copayer>((resolve, reject) => {
    storage.getSession(opts.copayerId, (err, s) => {
      if (err) {
        return reject(err);
      }

      const isValid = s && s.id === opts.session && s.isValid();
      if (!isValid) {
        return reject(Errors.NOT_AUTHORIZED.withMessage('Session expired'));
      }

      storage.fetchCopayerLookup(opts.copayerId).then(copayer => {
        if (!copayer) {
          return reject(Errors.NOT_AUTHORIZED.withMessage('Copayer not found'));
        }

        return resolve(copayer);
      }).catch(err => reject(err));
    });
  });

  return copayer;
};

async function withSignature(storage: Storage, opts): Promise<Copayer | undefined> {
  if (!checkRequired(opts, ['copayerId', 'message', 'signature'])) {
    return;
  }

  const copayer = await storage.fetchCopayerLookup(opts.copayerId);
  if (!copayer) {
    throw Errors.NOT_AUTHORIZED.withMessage('Copayer not found');
  }

  const isValid = !!copayer.requestPubKeys.find(pubKey => Utils.verifyMessage(opts.message, opts.signature, pubKey.key));
  if (!isValid) {
    throw Errors.NOT_AUTHORIZED.withMessage('Invalid signature');
  }

  return copayer;
};


export function authRequest(opts?: Types.AuthRequestOpts): express.RequestHandler {
  opts = opts || {};

  return async function(req, res, next) {
    try {
      const storage = WalletService.getStorage();
      const credentials = getCredentials(req);
      if (!credentials) {
        throw Errors.NOT_AUTHORIZED;
      }

    
      const auth = {
        copayerId: credentials.copayerId,
        message: getMessage(req),
        signature: credentials.signature,
        clientVersion: req.header('x-client-version'),
        userAgent: req.header('user-agent'),
        walletId: req.header('x-wallet-id'),
        session: opts.allowSession ? credentials.session : undefined
      };

      const copayer = await (auth.session ? withSession(storage, auth) : withSignature(storage, auth));
      req.copayer = copayer;
    } catch (err) {
      return returnAuthError(err, req, res);
    }

    return next();
  };
};