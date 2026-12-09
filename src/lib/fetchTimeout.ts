/** Shared AbortSignal.timeout wrapper for outbound provider fetches. */

export const DEFAULT_FETCH_TIMEOUT_MS = 20_000;

/** Fetch that aborts after `timeoutMs` (default 20s). Pass an existing `signal`
    to combine: either abort wins. */
export function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, signal: outer, ...rest } = init;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal =
    outer && typeof AbortSignal.any === "function"
      ? AbortSignal.any([outer, timeout])
      : outer
        ? outer
        : timeout;
  return fetch(input, { ...rest, signal });
}
