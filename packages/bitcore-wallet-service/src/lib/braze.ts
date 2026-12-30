import request from 'request';
import config from '../config';
import { brazeAnalyticsTarget } from './brazeConfig';
import { logger } from './logger';

const TRACK_EVENT_TIMEOUT_MS = 3000;
export interface BrazeTrackEvent {
  externalId?: string; // trackEvent skips the call when absent
  name: string;
  time?: string; // ISO8601, defaults to now
  properties?: Record<string, any>;
}

export interface BrazeEvent {
  name: string;
  external_id: string;
  time: string;
  properties: Record<string, unknown>;
  _update_existing_only?: boolean;
}

class BrazeService {
  request = request;

  trackEvent(event: BrazeTrackEvent): Promise<void> {
    if (!event.externalId) {
      logger.debug('Braze trackEvent skipped: missing externalId');
      return Promise.resolve();
    }
    return this.trackEvents([{
      external_id: event.externalId,
      name: event.name,
      time: event.time || new Date().toISOString(),
      properties: event.properties || {}
    }]);
  }

  // Best effort. Even HTTP success can mean partial acceptance, so never replay the batch.
  trackEvents(events: BrazeEvent[], target = brazeAnalyticsTarget(config.braze)): Promise<void> {
    if (!events.length) return Promise.resolve();
    if (!target) {
      logger.warn('Braze tracking skipped: bwsTrackEventApi/bwsTrackEventApiKey not configured');
      return Promise.resolve();
    }
    return new Promise(resolve => {
      const done = (err, response?, body?) => {
        const data = body ?? response?.body;
        const status = response?.statusCode;
        const errorCount = Array.isArray(data?.errors) ? data.errors.length : 0;
        if (err || !(status >= 200 && status < 300) || data?.message !== 'success' || errorCount ||
            (data.events_processed != null && data.events_processed !== events.length)) {
          logger.warn('Braze tracking failed or incomplete: %o', { status, count: events.length, errorCount });
        }
        resolve();
      };
      try {
        this.request({
          method: 'POST', url: target.usersTrackUrl,
          headers: { 'Content-Type': 'application/json', Authorization: target.authorization },
          json: true, body: { events }, timeout: TRACK_EVENT_TIMEOUT_MS, followRedirect: false
        }, done);
      } catch (err) {
        done(err);
      }
    });
  }
}

export const brazeService = new BrazeService();
