/**
 * Network failures, told apart from a vendor's answer.
 *
 * A connection that never opened (refused, no DNS, connect timeout) never reached the
 * vendor: another key may take the request at once (lib/keys.ts keyedFetch), and the take
 * is not one of the shot's tries (lib/queue/editorOps.ts notSent). A flaky proxy between
 * 12:34 and 12:41 UTC on 2026-12-18 failed 12 frame redraws with "fetch failed" and the
 * auto-fix spent every try of three shots on it.
 */

const CONNECT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNABORTED']);

function codes(err: unknown): string[] {
  const out: string[] = [];
  let e: unknown = err;
  for (let i = 0; i < 5 && e && typeof e === 'object'; i++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') out.push(code);
    e = (e as { cause?: unknown }).cause;
  }
  return out;
}

/** The connection never opened: nothing was sent, so another key or a later try is safe. */
export function connectFailed(err: unknown): boolean {
  return codes(err).some((c) => CONNECT_CODES.has(c));
}

/** A request that died on the network with no answer (not a timeout, not the vendor's refusal). */
const NETWORK = /\bfetch failed\b|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT|socket hang up|other side closed/i;

export function networkFailed(err: unknown): boolean {
  if (connectFailed(err)) return true;
  const m = err instanceof Error ? `${err.message} ${String((err as { cause?: unknown }).cause ?? '')}` : String(err);
  return NETWORK.test(m);
}
