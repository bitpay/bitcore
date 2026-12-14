import { HttpsProxyAgent } from 'https-proxy-agent';
import { getProxyForUrl } from 'proxy-from-env';
import type { AxiosRequestConfig } from 'axios';

/**
 * Axios options for a request to `url` that has to finish within `timeoutMs`.
 *
 * Axios's `timeout` doesn't cover the CONNECT handshake when it tunnels an HTTPS
 * request through a proxy (HTTPS_PROXY), so a proxy that never answers would
 * hold the request open. The abort signal enforces the same deadline on the
 * whole request, tunnel included.
 *
 * Axios's own tunnel also leaves its CONNECT socket open after the request is
 * aborted. So when a proxy applies to `url`, the request gets its own tunnel,
 * whose socket the same signal closes.
 */
export function timeoutOptions(url: string, timeoutMs: number): AxiosRequestConfig {
  if (!(timeoutMs > 0)) {
    return { timeout: timeoutMs };
  }
  // AbortSignal.timeout throws unless it gets a whole number of milliseconds a timer can hold
  const signal = AbortSignal.timeout(Math.min(Math.ceil(timeoutMs), 2 ** 31 - 1));
  // Empty when no proxy is set for the URL's protocol or NO_PROXY matches it
  const proxyUrl: string = url.startsWith('https:') ? getProxyForUrl(url) : '';
  if (!proxyUrl) {
    return { timeout: timeoutMs, signal };
  }
  return { timeout: timeoutMs, signal, proxy: false, httpsAgent: new HttpsProxyAgent(proxyUrl, { signal }) };
}

/**
 * Whether axios gave up on a request because its deadline passed: ECONNABORTED
 * from `timeout`, or ERR_CANCELED from the signal set by timeoutOptions.
 */
export function isTimeoutError(error: any): boolean {
  return error?.code === 'ECONNABORTED' || error?.code === 'ERR_CANCELED';
}
