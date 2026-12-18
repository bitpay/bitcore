// Helpers for putting client-supplied values into URLs that BWS sends to partner APIs.
// A value must not be able to change the path or add query parameters to such a request.

const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

// Every character is visible ASCII: the range \x21 ('!') to \x7E ('~') covers letters,
// digits and punctuation. It excludes space (\x20), control characters such as \n or \0
// (\x00-\x1F), DEL (\x7F) and all non-ASCII characters, none of which can appear in a URL
// without being percent-encoded. It is written as a range of allowed characters, not a
// list of forbidden ones, so a character nobody thought of is rejected by default.
const VISIBLE_ASCII_PATTERN = /^[\x21-\x7E]+$/;

// Visible ASCII characters that give a query string its structure, so a raw value holding
// one could add or alter parameters: '&' starts a parameter, '=' splits its name from its
// value, '?' starts a query, '#' starts a fragment (cutting off the rest) and '%' starts an
// encoded sequence the server decodes (e.g. '%26' becomes '&').
const QUERY_SYNTAX_PATTERN = /[&#?=%]/;

/**
 * True for a value that can be put in a URL path segment as is: a non-empty string of
 * letters, digits, '_' and '-'. Rejects '', '.', '..', '/', '?', '#', '%' and non-strings.
 */
export function isSafeId(value: unknown, maxLength = 128): value is string {
  return typeof value === 'string' && value.length <= maxLength && SAFE_ID_PATTERN.test(value);
}

/**
 * True for a free-form value (e.g. an ID the client chose) that is safe as one URL path
 * segment once passed through encodeURIComponent(). Encoding handles most characters, but
 * not '.', so '' / '.' / '..' are rejected because the URL resolves them to another path.
 * '/', '\' and '%' are rejected too, since some servers and proxies decode '%2F' / '%5C' /
 * '%25' before routing, and so are control characters. Prefer isSafeId() when the format is
 * known; ALWAYS encode the value when building the path.
 */
export function isSafePathSegment(value: unknown, maxLength = 256): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > maxLength) return false;
  if (value === '.' || value === '..') return false;
  // eslint-disable-next-line no-control-regex
  return !/[/\\%\x00-\x1F\x7F]/.test(value);
}

/**
 * True for a value that can be appended to a query string without encoding and cannot
 * change its structure: a finite number, a boolean, or a non-empty string of visible ASCII
 * characters other than '&', '#', '?', '=' and '%'.
 *
 * For signed requests (Banxa), whose query values must be sent exactly as they were signed
 * and so cannot be encoded. Use queryParam() wherever the value can be encoded instead.
 *
 * Note that '+' is allowed, and many servers decode it in a query as a space.
 */
export function isSafeRawQueryValue(value: unknown, maxLength = 256): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > maxLength) return false;
  return VISIBLE_ASCII_PATTERN.test(value) && !QUERY_SYNTAX_PATTERN.test(value);
}

/** One query parameter, with the value URI-encoded. */
export function queryParam(name: string, value: unknown): string {
  return `${name}=${encodeURIComponent(String(value))}`;
}
