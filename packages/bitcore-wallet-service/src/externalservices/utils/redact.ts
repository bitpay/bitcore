// Helpers for keeping partner credentials out of the logs.

// A query parameter whose value is a credential: its name ends in "key", "secret" or "token",
// in any case (e.g. apiKey, hostApiKey, partnerApiKey, public_key, secret). The value runs to
// the next '&', '#', quote or whitespace, so the pattern also works on a URL inside a longer message.
const SECRET_QUERY_PARAM_PATTERN = /([?&][^=&#?\s]*(?:key|secret|token)=)[^&#\s"']*/gi;

/**
 * Returns the text (a URL, or a message such as an error that may contain one) with the value of
 * every credential query parameter replaced by '***'. Use it on any URL or request error that is
 * logged.
 */
export function redactUrl(text: unknown): string {
  return String(text).replace(SECRET_QUERY_PARAM_PATTERN, '$1***');
}
