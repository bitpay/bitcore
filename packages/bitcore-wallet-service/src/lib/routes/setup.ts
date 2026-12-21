import { isIP } from 'net';
import compression from 'compression';
import express from 'express';
import RateLimit from 'express-rate-limit';
import config from '../../config';
import { Common } from '../common';
import { logger, transports } from '../logger';
import { WalletService } from '../server';
import { LogMiddleware } from './middleware/log';

const Defaults = Common.Defaults;

export function setupAppMiddleware(app: express.Express, opts) {
  app.use(compression());

  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'x-signature,x-identity,x-identities,x-session,x-client-version,x-wallet-id,X-Requested-With,Content-Type,Authorization'
    );
    res.setHeader('x-service-version', WalletService.getServiceVersion());
    next();
  });

  app.use((req, res, next) => {
    if ('OPTIONS' == req.method) {
      res.sendStatus(200);
      res.end();
      return;
    }
    next();
  });

  app.enable('trust proxy');

  app.use((req, res, next) => {
    req.on('abort', () => {
      logger.warn('Request aborted by the client');
    });
    next();
  });

  const POST_LIMIT = 1024 * 100;
  const POST_LIMIT_LARGE = 2 * 1024 * 1024;

  // Capture raw body for webhook routes (needed for HMAC signature verification)
  const captureRawBody = (req: any, _res: any, buf: Buffer) => {
    if (req.path?.includes('/webhook')) {
      req.rawBody = buf.toString('utf8');
    }
  };

  app.use((req, res, next) => {
    if (req.path.includes('/txproposals') || req.path.includes('/tss/')) {
      return express.json({ limit: POST_LIMIT_LARGE, verify: captureRawBody })(req, res, next);
    } else {
      return express.json({ limit: POST_LIMIT, verify: captureRawBody })(req, res, next);
    }
  });

  app.use((req, res, next) => {
    if (config.maintenanceOpts.maintenanceMode === true) {
      const errorCode = 503;
      const errorMessage = 'BWS down for maintenance';
      res.status(503).send({ code: errorCode, message: errorMessage });
    } else {
      next();
    }
  });

  if (opts.disableLogs) {
    for (const transport of transports) {
      transport.level = 'error';
    }
  } else {
    app.use(LogMiddleware());
  }
}

export function createTransakOtpLimiter(opts) {
  if (Defaults.RateLimit.transakOtp && !opts.ignoreRateLimiter) {
    logger.info(
      'Limiting Transak verification codes per IP and per email: %o req/h',
      ((Defaults.RateLimit.transakOtp.max / Defaults.RateLimit.transakOtp.windowMs) * 60 * 60 * 1000).toFixed(2)
    );
    const ipLimiter = new RateLimit({
      ...Defaults.RateLimit.transakOtp,
      keyGenerator: req => req.header('CF-Connecting-IP') || req.ip
    });
    const emailLimiter = new RateLimit({
      ...Defaults.RateLimit.transakOtp,
      keyGenerator: req => String(req.body?.email ?? '').trim().toLowerCase()
    });
    return (req, res, next) => {
      ipLimiter(req, res, err => (err ? next(err) : emailLimiter(req, res, next)));
    };
  }

  return (req, res, next) => {
    next();
  };
}

export function createEstimateFeeLimiter(opts) {
  if (Defaults.RateLimit.estimateFee && !opts.ignoreRateLimiter) {
    logger.info(
      'Limiting estimate fee per IP: %o req/h',
      ((Defaults.RateLimit.estimateFee.max / Defaults.RateLimit.estimateFee.windowMs) * 60 * 60 * 1000).toFixed(2)
    );
    return new RateLimit(Defaults.RateLimit.estimateFee);
  }

  return (req, res, next) => {
    next();
  };
}

export function createPriceAlertLimiter(opts) {
  if (opts.ignoreRateLimiter) return (_req, _res, next) => next();
  return new RateLimit({
    ...Defaults.RateLimit.priceAlerts,
    keyGenerator: (req: express.Request) => {
      const cfIp = req.header('CF-Connecting-IP');
      const peer = req.socket.remoteAddress;
      // Use Express's existing trust decision for the immediate socket peer.
      const trustProxy = req.app.get('trust proxy fn');
      if (peer && cfIp && isIP(cfIp) && trustProxy(peer, 0)) return cfIp;
      return req.ip;
    }
  });
}
