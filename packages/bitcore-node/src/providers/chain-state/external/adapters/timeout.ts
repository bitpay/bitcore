/**
 * Axios options for a request that has to finish within `timeoutMs`.
 *
 * Axios's `timeout` doesn't cover the CONNECT handshake when it tunnels an HTTPS
 * request through a proxy (HTTPS_PROXY), so a proxy that never answers would
 * hold the request open. The abort signal enforces the same deadline on the
 * whole request, tunnel included.
 */
export function timeoutOptions(timeoutMs: number): { timeout: number; signal?: AbortSignal } {
  if (!(timeoutMs > 0)) {
    return { timeout: timeoutMs };
  }
  return { timeout: timeoutMs, signal: AbortSignal.timeout(timeoutMs) };
}

/**
 * Whether axios gave up on a request because its deadline passed: ECONNABORTED
 * from `timeout`, or ERR_CANCELED from the signal set by timeoutOptions.
 */
export function isTimeoutError(error: any): boolean {
  return error?.code === 'ECONNABORTED' || error?.code === 'ERR_CANCELED';
}
