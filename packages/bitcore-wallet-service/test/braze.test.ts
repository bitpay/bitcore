import { expect } from 'chai';
import sinon from 'sinon';
import config from '../src/config';
import { brazeService } from '../src/lib/braze';
import logger from '../src/lib/logger';

describe('Shared Braze tracking', () => {
  let previous;
  let http;
  beforeEach(() => {
    previous = config.braze;
    config.braze = { bwsTrackEventApi: 'https://events.invalid/relay/', bwsTrackEventApiKey: 'private-key' };
    http = sinon.stub(brazeService, 'request');
    sinon.stub(logger, 'warn');
  });
  afterEach(() => {
    config.braze = previous;
    sinon.restore();
  });

  it('sends the webhook caller’s single event without applying the alert profile policy', async () => {
    http.callsArgWith(1, null, { statusCode: 201 }, { message: 'success', events_processed: 1 });
    const event = { externalId: 'profile', name: 'Webhook', properties: { partner: 'partner' }, time: new Date().toISOString() };
    await brazeService.trackEvent(event);
    const request = http.firstCall.args[0];
    expect(request).to.include({ method: 'POST', url: 'https://events.invalid/relay/users/track', timeout: 3000, followRedirect: false });
    expect(request.headers.Authorization).to.equal('Bearer private-key');
    expect(request.body.events).to.deep.equal([{ external_id: 'profile', name: 'Webhook', time: event.time, properties: event.properties }]);
    expect((logger.warn as sinon.SinonStub).called).to.equal(false);
  });

  it('skips missing identities, empty batches and disabled tracking', async () => {
    await brazeService.trackEvent({ externalId: '', name: 'Webhook' });
    await brazeService.trackEvents([]);
    delete config.braze.bwsTrackEventApiKey;
    await brazeService.trackEvent({ externalId: 'user', name: 'Webhook' });
    expect(http.called).to.equal(false);
  });

  it('resolves after synchronous and asynchronous failures without logging the request or provider details', async () => {
    http.onFirstCall().throws(new Error('private-key'));
    http.onSecondCall().callsArgWith(1, new Error('private-user'));
    http.onThirdCall().callsArgWith(1, null, { statusCode: 403 }, { message: 'private-key' });
    for (let i = 0; i < 3; i++) await brazeService.trackEvent({ externalId: 'private-user', name: 'Webhook' });
    const warnings = (logger.warn as sinon.SinonStub).getCalls().map(call => call.args);
    expect(warnings).to.have.length(3);
    expect(JSON.stringify(warnings)).not.to.include('private-');
  });
});
