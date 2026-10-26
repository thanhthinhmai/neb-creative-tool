import { classifyVendorError } from '../domain/vendorErrors';
import { activeSignal } from './cancel';

/**
 * Retry a vendor call that was refused for going too fast (429, "rate
 * limit", "resource exhausted") — the request did no work and is not billed,
 * so it is tried again after a growing pause instead of losing the shot.
 *
 * Anything else is thrown at once: an out-of-credits 429 (OpenAI's
 * insufficient_quota) is classified as quota, not as a rate limit, and
 * retrying a refused prompt or a bad key only repeats the refusal.
 */
export async function retryRateLimited<T>(
  vendor: string,
  call: () => Promise<T>,
  opts: { tries?: number; baseMs?: number } = {},
): Promise<T> {
  const tries = opts.tries ?? 5;
  const base = opts.baseMs ?? Number(process.env.RATE_LIMIT_BASE_MS ?? 2000);
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (attempt >= tries || classifyVendorError(message).code !== 'rate_limited' || activeSignal()?.aborted) throw err;
      const wait = base * 2 ** (attempt - 1) + Math.random() * 500;
      console.warn(`[${vendor}] rate limited (attempt ${attempt}/${tries}); retrying in ${Math.round(wait / 1000)}s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
