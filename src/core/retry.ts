/**
 * Bounded retry for requests that are safe to repeat (reads, upserts, content-addressed writes). A 429, a 5xx or a dropped
 * connection says nothing about the request itself, so it is tried again after a short, growing pause (or the server's
 * Retry-After, capped). After the last try the final response, or the final network error, is handed back unchanged.
 */
export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const TRANSIENT_STATUS = new Set([429, 500, 502, 503, 504]);
const MAX_WAIT_MS = 10_000;

export function retryDelay(res: Response | null, attempt: number): number {
  const ra = res?.headers.get("retry-after");
  const secs = ra === null || ra === undefined ? NaN : Number(ra);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, MAX_WAIT_MS);
  return Math.min(500 * 2 ** attempt, MAX_WAIT_MS);
}

/** onlyRateLimit: the request may not be repeatable (a plain INSERT, a CREATE TABLE), so only a 429, which means it never ran, is retried. */
export async function fetchWithRetry(send: () => Promise<Response>, o: { retries?: number; sleep?: Sleep; onlyRateLimit?: boolean } = {}): Promise<Response> {
  const retries = o.retries ?? 3;
  const sleep = o.sleep ?? realSleep;
  for (let attempt = 0; ; attempt++) {
    let res: Response | null = null;
    let err: unknown;
    try {
      res = await send();
    } catch (e) {
      err = e;
    }
    if (res && !(o.onlyRateLimit ? res.status === 429 : TRANSIENT_STATUS.has(res.status))) return res;
    if (!res && o.onlyRateLimit) throw err;
    if (attempt >= retries) {
      if (res) return res;
      throw err;
    }
    await sleep(retryDelay(res, attempt));
  }
}
