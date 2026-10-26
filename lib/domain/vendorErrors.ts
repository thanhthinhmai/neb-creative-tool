/**
 * What went wrong at a vendor, in a few kinds a person can act on — the raw
 * message ("grok video 403: [xai/grok-imagine-video] [xai] {"code":
 * "personal-team-blocked:spending-limit"…") says it, but nobody should have
 * to read JSON to learn the account is out of credits.
 *
 * Pure, so the worker (to decide whether to retry, and to store the kind)
 * and the pages (to say it) read errors the same way.
 */

export type VendorErrorCode =
  | 'quota' // out of credits / spending limit / quota exhausted: retrying will not help
  | 'rate_limited' // too many requests right now: wait and retry
  | 'content_policy' // the prompt or a reference was refused
  | 'auth' // bad or missing key, expired session
  | 'timeout'
  | 'upstream' // the vendor's own server failed
  | 'bad_request' // something in the request the vendor rejects (size, field)
  | 'cancelled'
  | 'unknown';

export interface VendorErrorInfo {
  code: VendorErrorCode;
  /** One line for the page. */
  label: string;
  /** What to do about it. */
  hint: string;
  /** Worth retrying by itself, after a pause. */
  retryable: boolean;
}

const RULES: { code: VendorErrorCode; test: RegExp }[] = [
  // Before rate limits: OpenAI answers "insufficient_quota" with a 429 too,
  // and xAI's "resource-exhausted" is a rate limit, not a quota.
  { code: 'cancelled', test: /\bcancel(l)?ed\b|STOPPED_BY_CLIENT/i },
  {
    code: 'quota',
    test: /run out of credits|spending[- ]limit|insufficient[_ ]quota|exceeded your current quota|billing|out of credit|no credits|balance (is )?(too low|exhausted)|exhausted balance|payment required|\b402\b/i,
  },
  { code: 'rate_limited', test: /\b429\b|rate[- ]?limit|too many requests|resource[-_ ]exhausted|requests per (second|minute)/i },
  { code: 'content_policy', test: /content[_ ]policy|safety (system|filter)|moderation|flagged|violat|not allowed by our|sensitive content|nsfw/i },
  { code: 'auth', test: /\b401\b|unauthori[sz]ed|invalid (api )?key|incorrect api key|api key (is )?(missing|not set)|forbidden.*key|authentication|cookie expired|session expired/i },
  { code: 'timeout', test: /timed out|timeout|deadline exceeded|ETIMEDOUT/i },
  { code: 'upstream', test: /\b50[0-4]\b|internal server error|bad gateway|service unavailable|upstream|ECONNRESET|socket hang up/i },
  { code: 'bad_request', test: /\b400\b|\b422\b|invalid (size|value|argument)|unsupported|must be|failed to deserialize/i },
];

const TEXT: Record<VendorErrorCode, { label: string; hint: string; retryable: boolean }> = {
  quota: { label: 'Out of credits at the provider', hint: 'Top up or change plan with that provider, then regenerate.', retryable: false },
  rate_limited: { label: 'Rate limited by the provider', hint: 'Too many requests at once; it is retried automatically — regenerate if it still failed.', retryable: true },
  content_policy: { label: 'Refused by the provider’s content filter', hint: 'Reword the prompt or change the reference image, then regenerate.', retryable: false },
  auth: { label: 'Not authorised at the provider', hint: 'Check the API key in .env.local (or reconnect the account), then regenerate.', retryable: false },
  timeout: { label: 'The provider took too long', hint: 'Regenerate; if it keeps happening the provider is overloaded.', retryable: true },
  upstream: { label: 'The provider’s server failed', hint: 'Regenerate in a minute.', retryable: true },
  bad_request: { label: 'The provider rejected the request', hint: 'See the details; usually a setting the model does not support.', retryable: false },
  cancelled: { label: 'Cancelled', hint: 'Regenerate when you want it.', retryable: false },
  unknown: { label: 'Generation failed', hint: 'See the details, then regenerate.', retryable: false },
};

export function classifyVendorError(message: string | null | undefined): VendorErrorInfo {
  const m = message ?? '';
  const code = RULES.find((r) => r.test.test(m))?.code ?? 'unknown';
  return { code, ...TEXT[code] };
}

/** Which vendor a raw message came from, when it says — for "Out of credits at Grok". */
export function vendorOf(message: string | null | undefined): string | null {
  const m = message ?? '';
  if (/grok|xai/i.test(m)) return 'Grok';
  if (/openai/i.test(m)) return 'OpenAI';
  if (/\bfal\b/i.test(m)) return 'fal';
  if (/elevenlabs/i.test(m)) return 'ElevenLabs';
  return null;
}
