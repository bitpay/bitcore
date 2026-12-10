'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import express from 'express';
import sinon from 'sinon';
import config from '../src/config';
import { brazeService } from '../src/lib/braze';
import { logger } from '../src/lib/logger';
import { registerWebhookRoutes } from '../src/lib/routes/webhooks';

const should = chai.should();

describe('Webhook routes', function() {
  const sandbox = sinon.createSandbox();

  const partners = ['simplex', 'moonpay', 'ramp', 'transak', 'banxa', 'sardine'];

  let trackEvent: sinon.SinonStub;
  let partnerConfigs: Record<string, any>;

  beforeEach(function() {
    sandbox.stub(logger, 'info');
    sandbox.stub(logger, 'warn');
    sandbox.stub(logger, 'error');
    trackEvent = sandbox.stub(brazeService, 'trackEvent').resolves();
    partnerConfigs = {};
    for (const partner of partners) {
      partnerConfigs[partner] = config[partner];
      config[partner] = { ...config[partner], webhooksEnabled: true };
    }
  });

  afterEach(function() {
    sandbox.restore();
    for (const partner of partners) {
      config[partner] = partnerConfigs[partner];
    }
  });

  function buildEvent(partner = 'moonpay') {
    return {
      partner,
      externalId: 'tx1',
      status: 'completed',
      eventName: 'transaction_updated',
      fiatAmount: 100,
      fiatCurrency: 'USD',
      cryptoAmount: 0.002,
      cryptoCurrency: 'BTC',
      paymentMethod: 'credit_debit_card',
      walletAddress: 'bc1qxyz',
      walletAddressTag: 'tag1',
      userId: 'user1',
      env: 'production',
      isEmbedded: false
    };
  }

  function setup() {
    const router = express.Router();
    const server: any = {
      externalServices: {},
      storage: {
        storeOnrampWebhookEvent: sinon.stub().resolves({ inserted: true, isStale: false })
      }
    };
    for (const partner of partners) {
      const handleWebhook = partner === 'transak'
        ? sinon.stub().resolves({ event: buildEvent(partner) })
        : sinon.stub().returns({ event: buildEvent(partner) });
      server.externalServices[partner] = { handleWebhook };
    }
    const context: any = {
      getServer: sinon.stub().returns(server),
      returnError: sinon.stub()
    };
    registerWebhookRoutes(router, context);
    const response: any = {
      headersSent: false,
      status: sinon.stub().returnsThis(),
      json: sinon.stub().returnsThis(),
      send: sinon.stub().returnsThis()
    };
    const request: any = { headers: {}, body: {}, query: {}, params: {} };
    return { router, server, context, request, response };
  }

  async function post(router, partner, request, response) {
    const layer = router.stack.find(l => l.route?.path === '/v1/service/:service/webhook' && l.route.methods.post);
    request.params.service = partner;
    await layer.route.stack[0].handle(request, response);
  }

  for (const partner of partners) {
    it(`should verify, store and track the event on POST /v1/service/${partner}/webhook`, async function() {
      const { router, server, request, response } = setup();
      const handler = server.externalServices[partner].handleWebhook;

      await post(router, partner, request, response);

      handler.calledOnceWithExactly(request).should.equal(true);
      server.storage.storeOnrampWebhookEvent.callCount.should.equal(1);
      server.storage.storeOnrampWebhookEvent.firstCall.args[0].event.partner.should.equal(partner);
      trackEvent.callCount.should.equal(1);
      response.status.calledOnceWithExactly(200).should.equal(true);
      response.json.calledOnceWithExactly({ ok: true }).should.equal(true);
    });
  }

  it('should answer 404 without verifying if webhooks are not enabled for the partner', async function() {
    const { router, server, context, request, response } = setup();
    config.moonpay = { ...config.moonpay, webhooksEnabled: false };

    await post(router, 'moonpay', request, response);

    response.status.calledOnceWithExactly(404).should.equal(true);
    context.getServer.called.should.equal(false);
    server.externalServices.moonpay.handleWebhook.called.should.equal(false);
  });

  for (const service of ['changelly', 'unknown', '__proto__', 'constructor']) {
    it(`should answer 404 for POST /v1/service/${service}/webhook`, async function() {
      const { router, context, request, response } = setup();

      await post(router, service, request, response);

      response.status.calledOnceWithExactly(404).should.equal(true);
      context.getServer.called.should.equal(false);
    });
  }

  describe('#handleWebhook', function() {
    const partner = 'moonpay';

    it('should send the event to Braze keyed by the user id', async function() {
      const { router, request, response } = setup();

      await post(router, partner, request, response);

      const tracked = trackEvent.firstCall.args[0];
      tracked.externalId.should.equal('user1');
      tracked.name.should.equal('BWS - ONRAMP Webhook Received');
      tracked.properties.should.deep.equal({
        partner: 'moonpay',
        status: 'completed',
        eventName: 'transaction_updated',
        externalId: 'tx1',
        fiatAmount: 100,
        fiatCurrency: 'USD',
        cryptoAmount: 0.002,
        cryptoCurrency: 'BTC',
        paymentMethod: 'credit_debit_card',
        walletAddress: 'bc1qxyz',
        walletAddressTag: 'tag1',
        env: 'production',
        isEmbedded: false
      });
    });

    it('should answer 200 without tracking a duplicate delivery', async function() {
      const { router, server, request, response } = setup();
      server.storage.storeOnrampWebhookEvent.resolves({ inserted: false, isStale: false });

      await post(router, partner, request, response);

      trackEvent.called.should.equal(false);
      response.status.calledOnceWithExactly(200).should.equal(true);
    });

    it('should answer 200 without tracking a stale (out-of-order) delivery', async function() {
      const { router, server, request, response } = setup();
      server.storage.storeOnrampWebhookEvent.resolves({ inserted: true, isStale: true });

      await post(router, partner, request, response);

      trackEvent.called.should.equal(false);
      response.status.calledOnceWithExactly(200).should.equal(true);
    });

    it('should answer 400 with a generic error and not store the event if verification fails', async function() {
      const { router, server, request, response } = setup();
      server.externalServices.moonpay.handleWebhook.throws(new Error('MoonPay webhook secret not configured'));

      await post(router, partner, request, response);

      response.status.calledOnceWithExactly(400).should.equal(true);
      response.json.calledOnceWithExactly({ error: 'Invalid webhook' }).should.equal(true);
      server.storage.storeOnrampWebhookEvent.called.should.equal(false);
      trackEvent.called.should.equal(false);
    });

    it('should answer 503 if verification could not run (retryable error)', async function() {
      const { router, server, request, response } = setup();
      const err: any = new Error('Transak webhook access token unavailable');
      err.retryable = true;
      server.externalServices.transak.handleWebhook.rejects(err);

      await post(router, 'transak', request, response);

      response.status.calledOnceWithExactly(503).should.equal(true);
      response.json.calledOnceWithExactly({ error: 'Webhook temporarily unavailable' }).should.equal(true);
      server.storage.storeOnrampWebhookEvent.called.should.equal(false);
    });

    it('should answer 400 if the event cannot be keyed for storage', async function() {
      const { router, server, request, response } = setup();
      const err: any = new Error('Missing onramp webhook eventName');
      err.invalidPayload = true;
      server.storage.storeOnrampWebhookEvent.rejects(err);

      await post(router, partner, request, response);

      response.status.calledOnceWithExactly(400).should.equal(true);
      response.json.calledOnceWithExactly({ error: 'Invalid webhook' }).should.equal(true);
      trackEvent.called.should.equal(false);
    });

    it('should answer 503 if storage is unavailable so the partner retries', async function() {
      const { router, server, request, response } = setup();
      server.storage.storeOnrampWebhookEvent.rejects(new Error('connection lost'));

      await post(router, partner, request, response);

      response.status.calledOnceWithExactly(503).should.equal(true);
      response.json.calledOnceWithExactly({ error: 'Webhook storage temporarily unavailable' }).should.equal(true);
      trackEvent.called.should.equal(false);
    });

    it('should answer 200 even if Braze tracking fails', async function() {
      const { router, request, response } = setup();
      trackEvent.rejects(new Error('Braze down'));

      await post(router, partner, request, response);
      await new Promise(resolve => setImmediate(resolve));

      response.status.calledOnceWithExactly(200).should.equal(true);
      (logger.warn as sinon.SinonStub).called.should.equal(true);
    });

    it('should answer 500 on an unexpected error', async function() {
      const { router, request, response } = setup();
      trackEvent.throws(new Error('unexpected'));

      await post(router, partner, request, response);

      response.status.calledOnceWithExactly(500).should.equal(true);
      response.json.calledOnceWithExactly({ error: 'Internal error handling webhook' }).should.equal(true);
    });

    it('should not answer twice if the error happens after the response was sent', async function() {
      const { router, request, response } = setup();
      response.json = sinon.stub().callsFake(() => {
        response.headersSent = true;
        throw new Error('socket closed');
      });

      await post(router, partner, request, response);

      response.status.calledOnceWithExactly(200).should.equal(true);
      response.json.callCount.should.equal(1);
    });

    it('should do nothing if no server instance is available', async function() {
      const { router, server, context, request, response } = setup();
      context.getServer.returns(undefined);

      await post(router, partner, request, response);

      server.externalServices.moonpay.handleWebhook.called.should.equal(false);
      response.status.called.should.equal(false);
    });
  });
});
