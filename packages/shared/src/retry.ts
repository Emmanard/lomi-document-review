/**
 * Seconds to wait before the next attempt, indexed by the attempt that just failed (1-based):
 * 5s, 20s, then 60s for every later attempt (so five attempts wait 5s, 20s, 60s, 60s).
 */
export function backoffSeconds(failedAttempt: number): number {
  if (failedAttempt <= 1) return 5;
  if (failedAttempt === 2) return 20;
  return 60;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Retries an async operation with a fixed delay; used for startup connections. */
export async function retryUntil<T>(
  fn: () => Promise<T>,
  opts: { attempts: number; delayMs: number; onError?: (err: unknown, attempt: number) => void },
): Promise<T> {
  let last: unknown;
  for (let i = 1; i <= opts.attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      opts.onError?.(err, i);
      if (i < opts.attempts) await sleep(opts.delayMs);
    }
  }
  throw last;
}
