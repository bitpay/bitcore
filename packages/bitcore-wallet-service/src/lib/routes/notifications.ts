import express from 'express';
import { Common } from '../common';
import {
  parseNotificationsQuery,
  parsePushNotificationsBrazeSubscribe,
  parsePushNotificationsBrazeUnsubscribe,
  parsePushNotificationsSubscribe,
  parsePushNotificationsUnsubscribe,
  parseTxConfirmationRef,
  parseTxConfirmationSubscribe
} from '../validators';
import type * as Types from '../../types/expressapp';
import type { GetNotificationsOpts } from '../../types/notifications';

const { Defaults } = Common;

interface RouteContext {
  getServerWithAuth: Types.GetServerWithAuthFn;
  logDeprecated: Types.LogDeprecatedFn;
  returnError: Types.ReturnErrorFn;
}

export function registerNotificationRoutes(router: express.Router, context: RouteContext) {
  const { getServerWithAuth, logDeprecated, returnError } = context;

  function subscriptionResponse(req: express.Request, res: express.Response) {
    return (err?: Error) => {
      if (err) return returnError(err, res, req);
      res.json({ ok: true });
    };
  }

  router.post('/v1/login/', (req, res) => {
    getServerWithAuth(req, res, server => {
      server.login({}, (err, session) => {
        if (err) return returnError(err, res, req);
        res.json(session);
      });
    });
  });

  router.post('/v1/logout/', (req, res) => {
    getServerWithAuth(req, res, server => {
      server.logout({}, err => {
        if (err) return returnError(err, res, req);
        res.end();
      });
    });
  });

  router.get('/v1/notifications/', (req, res) => {
    getServerWithAuth(
      req,
      res,
      {
        allowSession: true
      },
      server => {
        const parsed = parseNotificationsQuery(req.query);
        if (!parsed.success) return returnError(parsed.error, res, req);
        const query = parsed.data;
        const timeSpan = query.timeSpan
          ? Math.min(+query.timeSpan, Defaults.MAX_NOTIFICATIONS_TIMESPAN)
          : Defaults.NOTIFICATIONS_TIMESPAN;
        const opts: GetNotificationsOpts = { minTs: Date.now() - timeSpan * 1000 };
        if (query.notificationId) opts.notificationId = query.notificationId;

        server.getNotifications(opts, (err, notifications) => {
          if (err) return returnError(err, res, req);
          res.json(notifications);
        });
      }
    );
  });

  router.post('/v1/pushnotifications/subscriptions/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parsePushNotificationsSubscribe(req.body);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.pushNotificationsSubscribe(parsed.data, subscriptionResponse(req, res));
    });
  });

  router.post('/v2/pushnotifications/subscriptions/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parsePushNotificationsBrazeSubscribe(req.body);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.pushNotificationsBrazeSubscribe(parsed.data, subscriptionResponse(req, res));
    });
  });

  router.delete('/v1/pushnotifications/subscriptions/', (req, res) => {
    logDeprecated(req);
    getServerWithAuth(req, res, server => {
      server.pushNotificationsUnsubscribe({ token: 'dummy' }, subscriptionResponse(req, res));
    });
  });

  router.delete('/v2/pushnotifications/subscriptions/:token', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parsePushNotificationsUnsubscribe({ token: req.params['token'] });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.pushNotificationsUnsubscribe(parsed.data, subscriptionResponse(req, res));
    });
  });

  router.delete('/v3/pushnotifications/subscriptions/:externalUserId', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parsePushNotificationsBrazeUnsubscribe({ externalUserId: req.params['externalUserId'] });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.pushNotificationsBrazeUnsubscribe(parsed.data, subscriptionResponse(req, res));
    });
  });

  router.post('/v1/txconfirmations/', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseTxConfirmationSubscribe(req.body);
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.txConfirmationSubscribe(parsed.data, subscriptionResponse(req, res));
    });
  });

  router.delete('/v1/txconfirmations/:txid', (req, res) => {
    getServerWithAuth(req, res, server => {
      const parsed = parseTxConfirmationRef({ txid: req.params['txid'] });
      if (!parsed.success) return returnError(parsed.error, res, req);
      server.txConfirmationUnsubscribe(parsed.data, subscriptionResponse(req, res));
    });
  });
}
