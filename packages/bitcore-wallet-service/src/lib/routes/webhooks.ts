import express from 'express';
import config from '../../config';
import { brazeService } from '../braze';
import { logger } from '../logger';
import { OnrampWebhookEvent } from '../model/onrampWebhookEvent';
import type * as Types from '../../types/expressapp';

interface RouteContext {
  getServer: Types.GetServerFn;
  returnError: Types.ReturnErrorFn;
}

/**
 * Shared handler: parse/verify event via service handler, log it, optionally
 * store it, respond 200.
 * Invalid signatures and payloads that cannot be keyed get a 400; a storage
 * outage, or a verification that could not run (flagged `retryable`), gets a
 * 503 so the partner retries the delivery.
 * Never rejects: any unexpected error falls through to a 500 so the partner
 * always gets a response instead of hanging until it times out.
 *
 * storeEvent (when provided) must run BEFORE the Braze track call: partners
 * can (and do) redeliver the same event, so we only want to emit analytics
 * once per unique delivery. If storeEvent reports `inserted: false`, this was
 * already handled before (a duplicate/retry) and tracking is skipped. If it
 * reports `isStale: true`, a newer state for the same transaction was already
 * recorded (the partner delivered events out of order) and tracking is
 * skipped too, so a late/older update never overwrites newer state downstream.
 */
async function handleWebhook(
  req: express.Request,
  res: express.Response,
  partner: string,
  parseEvent: () => { event: OnrampWebhookEvent } | Promise<{ event: OnrampWebhookEvent }>,
  storeEvent?: (event: OnrampWebhookEvent) => Promise<{ inserted: boolean; isStale?: boolean } | undefined>
): Promise<express.Response> {
  let event: OnrampWebhookEvent;
  try {
    ({ event } = await parseEvent());
  } catch (err) {
    logger.error(`[webhook:${partner}] Failed to process payload: %o`, err);
    if ((err as any)?.retryable) {
      return res.status(503).json({ error: 'Webhook temporarily unavailable' });
    }
    // Return 400 so partner knows the payload was rejected (e.g. bad signature)
    return res.status(400).json({ error: 'Invalid webhook' });
  }

  try {
    logger.info(`[webhook:${partner}] Received event externalId=%s status=%s`, event?.externalId, event?.status);

    // Persist first (if applicable) so we know whether this delivery was
    // already handled before deciding whether to emit analytics for it.
    let isDuplicate = false;
    if (storeEvent) {
      try {
        const result = await storeEvent(event);
        isDuplicate = result?.inserted === false || result?.isStale === true;
        if (isDuplicate) {
          logger.info(`[webhook:${partner}] Duplicate or stale/out-of-order delivery detected, skipping Braze tracking externalId=%s`, event?.externalId);
        }
      } catch (err) {
        logger.error(`[webhook:${partner}] Failed to store event: %o`, err);
        if ((err as any)?.invalidPayload) {
          return res.status(400).json({ error: 'Invalid webhook' });
        }
        return res.status(503).json({ error: 'Webhook storage temporarily unavailable' });
      }
    }

    if (!isDuplicate) {
      // Fire-and-forget: analytics tracking must never block or fail the webhook ack.
      brazeService
        .trackEvent({
          externalId: event?.userId,
          name: 'BWS - ONRAMP Webhook Received',
          properties: {
            partner: event?.partner,
            status: event?.status,
            eventName: event?.eventName,
            externalId: event?.externalId,
            fiatAmount: event?.fiatAmount,
            fiatCurrency: event?.fiatCurrency,
            cryptoAmount: event?.cryptoAmount,
            cryptoCurrency: event?.cryptoCurrency,
            paymentMethod: event?.paymentMethod,
            walletAddress: event?.walletAddress,
            walletAddressTag: event?.walletAddressTag,
            env: event?.env,
            isEmbedded: event?.isEmbedded
          }
        })
        .catch(err => logger.warn(`[webhook:${partner}] Braze tracking failed: %o`, err));
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    // Safety net: guarantees a response even if something above throws
    // unexpectedly (e.g. a bug in a fire-and-forget call), instead of leaving
    // an unhandled rejection and the partner request hanging.
    logger.error(`[webhook:${partner}] Unexpected error handling webhook: %o`, err);
    if (res.headersSent) return res;
    return res.status(500).json({ error: 'Internal error handling webhook' });
  }
}

export function registerWebhookRoutes(router: express.Router, context: RouteContext) {
  const { getServer } = context;

  /**
   * POST /v1/service/:service/webhook
   * On/off-ramp partner event (banxa, moonpay, ramp, sardine, simplex, transak).
   * Answered with a 404 unless config.<partner>.webhooksEnabled is set; the
   * partner service's handleWebhook verifies the signature.
   */
  router.post('/v1/service/:service/webhook', (req, res) => {
    const partner = req.params.service;
    if (!config[partner]?.webhooksEnabled) {
      return res.status(404).send();
    }
    const server = getServer(req, res);
    if (!server) return;
    return handleWebhook(
      req, res, partner,
      () => server.externalServices[partner].handleWebhook(req),
      event => server.storage.storeOnrampWebhookEvent({ event })
    ).catch(err => logger.error(`[webhook:${partner}] Unhandled error: %o`, err));
  });
}
