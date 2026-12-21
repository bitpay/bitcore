export interface BrazeAnalyticsTarget {
  readonly usersTrackUrl: string;
  readonly authorization: string;
}

// Both endpoints use the exact, untrimmed token in their own Bearer header.
export function validBrazeKey(key: unknown): key is string {
  return typeof key === 'string' && /^[\x21-\x7e]+$/.test(key) &&
    !['you_have_to_put_something_here', 'braze_bws_track_event_api_key_here'].includes(key.toLowerCase());
}

export function brazeEndpoint(raw: unknown, path: 'messages/send' | 'users/track'): string | undefined {
  const base = typeof raw === 'string' ? raw.trim() : '';
  if (!/^https?:\/\//i.test(base) || /[\s\p{Cc}\\?#]/u.test(base)) return;
  try {
    const endpoint = new URL(base);
    if (!endpoint.hostname || endpoint.username || endpoint.password) return;
    endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/';
    return new URL(path, endpoint).href;
  } catch {
    return;
  }
}

export function brazeAnalyticsTarget(settings?: {
  bwsTrackEventApi?: unknown;
  bwsTrackEventApiKey?: unknown;
}): BrazeAnalyticsTarget | undefined {
  const usersTrackUrl = brazeEndpoint(settings?.bwsTrackEventApi, 'users/track');
  const key = settings?.bwsTrackEventApiKey;
  if (!usersTrackUrl || !validBrazeKey(key)) return;
  return { usersTrackUrl, authorization: 'Bearer ' + key };
}
