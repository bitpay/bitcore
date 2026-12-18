import { ReadPreference } from 'mongodb';
import { Config } from './config';
import type { ConfigType } from '../types/Config';

type ApiReadSettings = Pick<ConfigType['services']['api'], 'readPreference' | 'maxStalenessSeconds'>;

// the driver accepts lower values but every query then fails server selection
const MIN_MAX_STALENESS_SECONDS = 90;

/**
 * Builds the read preference for the API's heavy read-only lookups (address coins and balance, tx coins)
 * from `services.api`. Returns undefined when `readPreference` is unset, so those lookups keep the
 * connection's default. Throws on settings that would otherwise only fail once queries run.
 */
export function buildApiReadPreference({ readPreference, maxStalenessSeconds }: ApiReadSettings) {
  if (maxStalenessSeconds === undefined) {
    return readPreference ? new ReadPreference(readPreference as any, undefined as any) : undefined;
  }
  if (!readPreference) {
    throw new Error('services.api.maxStalenessSeconds requires services.api.readPreference');
  }
  if (!Number.isInteger(maxStalenessSeconds) || maxStalenessSeconds < MIN_MAX_STALENESS_SECONDS) {
    throw new Error(`services.api.maxStalenessSeconds must be an integer of at least ${MIN_MAX_STALENESS_SECONDS}`);
  }
  return new ReadPreference(readPreference as any, undefined as any, { maxStalenessSeconds });
}

/** Query options carrying the configured read preference for a heavy read-only API lookup; empty when unset. */
export function apiReadOptions(): { readPreference?: ReadPreference } {
  const readPreference = buildApiReadPreference(Config.for('api'));
  return readPreference ? { readPreference } : {};
}
