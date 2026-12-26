import { mkdirSync, rmdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { profileDir } from '../browser/chrome';
import { readJson, writeJson } from './jsonFile';
import { countJob } from './usage';
import { logEvent, logPace } from './events';
import { paceBlock } from './pacing';
import { accountService } from './service';

/**
 * The health of every account the app generates with — API keys, the Codex
 * and Claude sign-ins, the Flow and ChatGPT browser accounts — in one place,
 * shared by the app and the worker (a file next to the browser profiles).
 *
 * An account can be:
 *   resting     after a refusal, until a time: the provider's own reset time
 *               when it says one, else a growing wait for rate limits (2s → 5
 *               min, back to nothing after a success), 30 min for quota or
 *               credits, 2 min for a refused sign-in, 30s for a passing fault;
 *               for one model only (Claude's Opus week) or the whole account
 *   needs sign-in   its sign-in is gone for good (refresh token revoked); left
 *               out until it is signed in again or cleared by hand
 *   off         turned off by hand on the Accounts page
 *   paced       at its pace (lib/accounts/pacing.ts): too soon after its last
 *               job, or its jobs for the hour or day are used up; jobs wait
 * Three rate-limit refusals inside a minute rest it 15 minutes ("strikes"):
 * a page or quota reading that says there is room is not believed again.
 *
 * Account ids: "key:<fingerprint>", "codex:<slot>", "claude:<slot>",
 * "browser:<flow|flow-2|chatgpt…>".
 */

export type FailureKind = 'rate' | 'quota' | 'auth' | 'transient';

export interface Rest {
  until: number;
  reason: string;
  at: number;
}

export interface Health {
  rest?: Rest | null;
  /** Rests that hold for one model only (e.g. "opus"). */
  models?: Record<string, Rest>;
  backoff?: number;
  needsLogin?: { reason: string; at: number } | null;
  off?: boolean;
  strikes?: Record<string, number[]>;
  /** When its jobs started, the last 24 hours (pacing). */
  starts?: number[];
}

export type BlockKind = 'off' | 'login' | 'rest' | 'pace';

const RATE_BASE_MS = 2000;
const RATE_MAX_MS = 5 * 60_000;
const RATE_MAX_LEVEL = 15;
const QUOTA_MS = 30 * 60_000;
const AUTH_MS = 2 * 60_000;
const TRANSIENT_MS = 30_000;
/** A provider's reset time is believed up to this far ahead; then it is checked again. */
const MAX_RESET_MS = 6 * 60 * 60_000;
const STRIKE_WINDOW_MS = 60_000;
const STRIKE_COUNT = 3;
const STRIKE_REST_MS = 15 * 60_000;
/** When every account rests and the first is back within this, wait for it instead of failing. */
export const WAIT_FOR_REST_MS = 15_000;
/** Jobs run in the background: waiting for an account's pace is fine, up to this. */
export const WAIT_FOR_PACE_MS = 15 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const root = () => path.dirname(profileDir('flow'));
const file = () => path.join(root(), 'account-health.json');
const lockDir = () => path.join(root(), 'account-health.lock');

function readAll(): Record<string, Health> {
  return readJson<Record<string, Health>>(file(), () => ({}));
}

/** One writer at a time across the app and the worker: a lock directory (mkdir is atomic), taken over when stale. */
function withLock<T>(fn: () => T): T {
  mkdirSync(root(), { recursive: true });
  const deadline = Date.now() + 3000;
  for (;;) {
    try {
      mkdirSync(lockDir());
      break;
    } catch {
      try {
        if (Date.now() - statSync(lockDir()).mtimeMs > 5000) rmdirSync(lockDir());
      } catch {
        /* gone already */
      }
      if (Date.now() > deadline) break; // never block a job on the health file
      const until = Date.now() + 15;
      while (Date.now() < until) {
        /* short spin: the lock is held for a read and a write */
      }
    }
  }
  try {
    return fn();
  } finally {
    try {
      rmdirSync(lockDir());
    } catch {
      /* not ours any more */
    }
  }
}

function update(id: string, change: (h: Health) => Health | null): Health {
  return withLock(() => {
    const all = readAll();
    const next = change(all[id] ?? {});
    const now = Date.now();
    if (next) {
      // Ended rests are dropped as they are met.
      if (next.rest && next.rest.until <= now) next.rest = null;
      for (const [m, r] of Object.entries(next.models ?? {})) if (r.until <= now) delete next.models![m];
      all[id] = next;
    } else delete all[id];
    writeJson(file(), all);
    return next ?? {};
  });
}

export function health(id: string): Health {
  return readAll()[id] ?? {};
}

export function allHealth(): Record<string, Health> {
  return readAll();
}

/** The rest that holds now for this account (and model): the later of the account's and the model's. */
export function restNow(id: string, model?: string | null, h: Health = health(id)): Rest | null {
  const now = Date.now();
  const all = [h.rest, model ? h.models?.[model] : null].filter((r): r is Rest => Boolean(r && r.until > now));
  return all.sort((a, b) => b.until - a.until)[0] ?? null;
}

/** Why the account cannot be used now; null when it can. */
export function blockedReason(id: string, model?: string | null): { kind: BlockKind; reason: string; until?: number } | null {
  const h = health(id);
  if (h.off) return { kind: 'off', reason: 'turned off' };
  if (h.needsLogin) return { kind: 'login', reason: h.needsLogin.reason };
  const r = restNow(id, model, h);
  if (r) return { kind: 'rest', reason: r.reason, until: r.until };
  const p = paceBlock(id, h.starts);
  if (p) logPace(id, p.reason, p.until);
  return p ? { kind: 'pace', reason: p.reason, until: p.until } : null;
}

export function usable(id: string, model?: string | null): boolean {
  return !blockedReason(id, model);
}

/**
 * Accounts in the order to try them: usable ones in the order given; resting
 * and paced ones are left out, off and signed-out ones too. `soonest` is the
 * first resting or paced account to come back, for the message (or a wait).
 */
export function pickOrder<T>(
  items: T[],
  idOf: (item: T) => string,
  model?: string | null,
): {
  order: T[];
  soonest: { item: T; until: number; reason: string; kind: BlockKind } | null;
  blocked: { item: T; kind: BlockKind; reason: string }[];
} {
  const order: T[] = [];
  const blocked: { item: T; kind: BlockKind; reason: string }[] = [];
  let soonest: { item: T; until: number; reason: string; kind: BlockKind } | null = null;
  for (const item of items) {
    const b = blockedReason(idOf(item), model);
    if (!b) order.push(item);
    else {
      blocked.push({ item, kind: b.kind, reason: b.reason });
      if ((b.kind === 'rest' || b.kind === 'pace') && b.until && (!soonest || b.until < soonest.until))
        soonest = { item, until: b.until, reason: b.reason, kind: b.kind };
    }
  }
  return { order, soonest, blocked };
}

export function minutesLeft(until: number): string {
  const s = Math.max(1, Math.round((until - Date.now()) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  return m >= 90 ? `${Math.round(m / 60)} h` : `${m} min`;
}

/** The error when no account of a kind can take a job. */
export class AllAccountsResting extends Error {
  constructor(
    what: string,
    public until: number | null,
    detail: string,
    /** Every account is only waiting for its pace (none is resting after a refusal). */
    paced = false,
  ) {
    super(
      until
        ? paced
          ? `Every ${what} account is busy (pace); the first is free again in ${minutesLeft(until)} (${detail}).`
          : `Every ${what} account is resting; the first is back in ${minutesLeft(until)} (${detail}).`
        : `No ${what} account can be used: ${detail}.`,
    );
    this.name = 'AllAccountsResting';
  }
}

/**
 * pickOrder, and when nothing is usable: wait for an account coming back —
 * a resting one within WAIT_FOR_REST_MS, a paced one within WAIT_FOR_PACE_MS
 * (jobs run in the background; another job may take the freed slot first, so
 * it looks again each time) — else throw AllAccountsResting.
 */
export async function orderOrWait<T>(what: string, items: T[], idOf: (item: T) => string, model?: string | null, signal?: AbortSignal): Promise<T[]> {
  let picked = pickOrder(items, idOf, model);
  const started = Date.now();
  while (!picked.order.length && picked.soonest) {
    const s = picked.soonest;
    const limit = s.kind === 'pace' ? WAIT_FOR_PACE_MS - (Date.now() - started) : WAIT_FOR_REST_MS;
    if (s.until - Date.now() > limit) break;
    if (s.kind === 'pace') console.log(`[pace] ${what}: waiting ${minutesLeft(s.until)} (${s.reason})`);
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('Cancelled by user'));
      const t = setTimeout(resolve, Math.max(0, s.until - Date.now()) + 50 + Math.floor(Math.random() * 400));
      signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('Cancelled by user'))), { once: true });
    });
    picked = pickOrder(items, idOf, model);
    if (s.kind !== 'pace' && !picked.order.length) break;
  }
  if (picked.order.length) return picked.order;
  const detail = picked.blocked.length
    ? picked.blocked
        .slice(0, 3)
        .map((b) => b.reason)
        .join('; ')
    : 'none is set up';
  const paced = picked.blocked.length > 0 && picked.blocked.every((b) => b.kind === 'pace');
  const err = new AllAccountsResting(what, picked.soonest?.until ?? null, detail, paced);
  logEvent({ account: items.length ? accountService(idOf(items[0])) : what, kind: 'all-resting', text: err.message });
  throw err;
}

/** A job really started on the account (the request sent, the generation started): counted for its pace. */
export function noteStart(id: string): void {
  const now = Date.now();
  update(id, (h) => ({ ...h, starts: [...(h.starts ?? []).filter((t) => now - t < DAY_MS), now] }));
  // Day-by-day totals for Settings › Usage (kept 90 days; the starts above only 24 h).
  countJob(id, now);
}

/**
 * A refusal: rest the account (or one model of it). resetAt (ms) is the
 * provider's own reset time; retryAfterMs its Retry-After. Returns when it is
 * back.
 */
export function noteFailure(
  id: string,
  f: { kind: FailureKind; reason: string; status?: number; resetAt?: number | null; retryAfterMs?: number | null; model?: string | null; /** Longest rest allowed, over the usual 6 h cap (a flagged account rests a day). */ maxMs?: number },
): number {
  const now = Date.now();
  let until = 0;
  update(id, (h) => {
    let backoff = h.backoff ?? 0;
    let ms: number;
    if (f.resetAt && f.resetAt > now) ms = Math.min(f.resetAt - now, f.maxMs ?? MAX_RESET_MS);
    else if (f.retryAfterMs && f.retryAfterMs > 0) ms = Math.min(f.retryAfterMs, MAX_RESET_MS);
    else if (f.kind === 'rate') {
      backoff = Math.min(backoff + 1, RATE_MAX_LEVEL);
      ms = Math.min(RATE_BASE_MS * 2 ** (backoff - 1), RATE_MAX_MS);
    } else ms = f.kind === 'quota' ? QUOTA_MS : f.kind === 'auth' ? AUTH_MS : TRANSIENT_MS;
    until = now + Math.max(1000, ms);
    const rest: Rest = { until, reason: `${f.status ? `${f.status} ` : ''}${f.reason}`.slice(0, 200), at: now };
    if (f.model) return { ...h, backoff, models: { ...(h.models ?? {}), [f.model]: rest } };
    return { ...h, backoff, rest };
  });
  logEvent({
    account: id,
    kind: 'rest',
    text: `${f.model ? `${f.model} ` : ''}rests ${minutesLeft(until)} (until ${new Date(until).toLocaleTimeString()}): ${f.status ? `${f.status} ` : ''}${f.reason}`,
  });
  return until;
}

/**
 * A rate-limit refusal that the account's own numbers did not predict. The
 * third inside a minute rests it 15 minutes; returns true then.
 */
export function noteStrike(id: string, reason: string, model?: string | null): boolean {
  const now = Date.now();
  let tripped = false;
  update(id, (h) => {
    const key = model ?? '*';
    const list = [...(h.strikes?.[key] ?? []).filter((t) => now - t < STRIKE_WINDOW_MS), now];
    if (list.length < STRIKE_COUNT) return { ...h, strikes: { ...(h.strikes ?? {}), [key]: list } };
    tripped = true;
    const rest: Rest = { until: now + STRIKE_REST_MS, reason: `${STRIKE_COUNT} refusals in a minute: ${reason}`.slice(0, 200), at: now };
    const strikes = { ...(h.strikes ?? {}) };
    delete strikes[key];
    return model ? { ...h, strikes, models: { ...(h.models ?? {}), [model]: rest } } : { ...h, strikes, rest };
  });
  if (tripped) logEvent({ account: id, kind: 'strike', text: `${model ? `${model}: ` : ''}${STRIKE_COUNT} refusals in a minute — rests 15 min (${reason})` });
  return tripped;
}

/** A job got through: its rest (and that model's) ends, the rate-limit wait starts over. Writes only when there is something to clear. */
export function noteSuccess(id: string, model?: string | null): void {
  const h = health(id);
  const key = model ?? '*';
  if (!h.rest && !h.backoff && !(model && h.models?.[model]) && !h.strikes?.[key]?.length) return;
  update(id, (x) => {
    const models = { ...(x.models ?? {}) };
    if (model) delete models[model];
    const strikes = { ...(x.strikes ?? {}) };
    delete strikes[key];
    return { ...x, rest: null, backoff: 0, models, strikes };
  });
  if (h.rest || (model && h.models?.[model])) logEvent({ account: id, kind: 'success', text: `A job got through${model ? ` (${model})` : ''}: back in line` });
}

/** Why an account rests while a check in its window waits for the person. */
export const NEEDS_YOU_REASON = 'a check in its window waits for you';

/** The person answered it: that rest ends (a limit's rest stays). */
export function endNeedsYouRest(id: string): void {
  if (health(id).rest?.reason !== NEEDS_YOU_REASON) return;
  update(id, (h) => ({ ...h, rest: null }));
  logEvent({ account: id, kind: 'success', text: 'You answered the check in its window: back in line' });
}

export function markNeedsLogin(id: string, reason: string): void {
  const had = Boolean(health(id).needsLogin);
  update(id, (h) => ({ ...h, needsLogin: { reason: reason.slice(0, 200), at: Date.now() } }));
  if (!had) logEvent({ account: id, kind: 'needs-login', text: reason });
}

/** Signed in again: back in line, everything about the old sign-in forgotten. */
export function clearNeedsLogin(id: string): void {
  if (!health(id).needsLogin) return;
  update(id, (h) => ({ ...h, needsLogin: null }));
}

/** "Use again" on the Accounts page: every rest, strike and sign-in flag cleared. */
export function clearAll(id: string): void {
  // Its starts stay: "Use again" does not let it run faster than its pace.
  update(id, (h) => ({ off: h.off, starts: h.starts }));
  logEvent({ account: id, kind: 'manual', text: 'Use again: rests, strikes and sign-in flag cleared by hand' });
}

export function setOff(id: string, off: boolean): void {
  update(id, (h) => ({ ...h, off }));
  logEvent({ account: id, kind: 'manual', text: off ? 'Turned off by hand' : 'Turned on by hand' });
}

export function forget(id: string): void {
  update(id, () => null);
}

/** For the page: what holds now, in words a person reads. */
export function healthRow(id: string): {
  state: 'ok' | 'resting' | 'login' | 'off';
  reason: string | null;
  until: number | null;
  models: { model: string; until: number; reason: string }[];
} {
  const h = health(id);
  const now = Date.now();
  const models = Object.entries(h.models ?? {})
    .filter(([, r]) => r.until > now)
    .map(([model, r]) => ({ model, until: r.until, reason: r.reason }));
  if (h.off) return { state: 'off', reason: 'Turned off', until: null, models };
  if (h.needsLogin) return { state: 'login', reason: h.needsLogin.reason, until: null, models };
  if (h.rest && h.rest.until > now) return { state: 'resting', reason: h.rest.reason, until: h.rest.until, models };
  return { state: 'ok', reason: null, until: null, models };
}

/** The Retry-After header as ms (seconds or an HTTP date). */
export function retryAfterMs(res: Response): number | null {
  const v = res.headers.get('retry-after');
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return n * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t - Date.now() : null;
}
