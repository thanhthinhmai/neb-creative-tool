import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { profileDir } from '../browser/chrome';
import { fetchFor } from '../proxy/proxy';
import { codexId, codexSlots, codexTokens, readTokens } from './auth';

/**
 * How much of the ChatGPT plan's Codex limits "ChatGPT · direct" has used, and
 * when they reset: the endpoint Codex's own /status reads
 * (chatgpt.com/backend-api/wham/usage). A Plus plan has one weekly window.
 * Read at most every few minutes; kept per account (slot 1 codex-usage.json,
 * slot N codex-usage-N.json) for the banner and for picking the account an
 * image goes to.
 */

export interface CodexWindow {
  percent: number;
  /** The window's length, seconds (604800 = a week). */
  windowSeconds: number | null;
  /** When it resets, ms since the epoch. */
  resetsAt: number | null;
}

export interface CodexUsage {
  plan: string | null;
  email: string | null;
  primary: CodexWindow | null;
  secondary: CodexWindow | null;
  limitReached: boolean;
  at: number;
}

const file = (slot = 1) => path.join(path.dirname(profileDir('chatgpt')), slot <= 1 ? 'codex-usage.json' : `codex-usage-${slot}.json`);
const FRESH_MS = 5 * 60_000;

/** A slot's last read usage (slot 1 by default). */
export async function readCodexUsage(slot = 1): Promise<CodexUsage | null> {
  try {
    return JSON.parse(await readFile(file(slot), 'utf8')) as CodexUsage;
  } catch {
    return null;
  }
}

async function save(slot: number, next: CodexUsage): Promise<void> {
  await mkdir(path.dirname(file(slot)), { recursive: true });
  await writeFile(file(slot), JSON.stringify(next, null, 2));
}

/** Is the account at its limit now, as last read (a limit whose window has reset no longer counts). */
export function codexAtLimit(u: CodexUsage | null): boolean {
  if (!u) return false;
  const live = [u.primary, u.secondary].filter((w): w is CodexWindow => Boolean(w && !(w.resetsAt && w.resetsAt < Date.now())));
  if (u.limitReached) {
    // No window to say when it ends: an hour after it was seen.
    const resets = live.map((w) => w.resetsAt ?? 0).filter(Boolean);
    return resets.length ? true : Date.now() - u.at < 60 * 60_000;
  }
  return live.some((w) => w.percent >= 100);
}

/** Mark an account at its limit after a refused image, until its usage is read again. */
export async function noteCodexLimit(slot: number): Promise<void> {
  const prev = await readCodexUsage(slot);
  await save(slot, {
    plan: prev?.plan ?? null,
    email: prev?.email ?? null,
    primary: prev?.primary ?? null,
    secondary: prev?.secondary ?? null,
    limitReached: true,
    at: Date.now(),
  }).catch(() => {});
}

interface Window {
  used_percent?: number;
  limit_window_seconds?: number;
  reset_at?: number;
}

/** A slot's usage now, from the cache when it is a few minutes old or less; null when not signed in. */
export async function codexUsage(force = false, slot = 1): Promise<CodexUsage | null> {
  const cached = await readCodexUsage(slot);
  if (!force && cached && Date.now() - cached.at < FRESH_MS) return cached;
  if (!(await readTokens(slot))?.refreshToken) return null;
  try {
    const t = await codexTokens(slot);
    const res = await (
      await fetchFor(codexId(slot))
    )('https://chatgpt.com/backend-api/wham/usage', {
      headers: {
        authorization: `Bearer ${t.accessToken}`,
        originator: 'codex_cli_rs',
        ...(t.accountId ? { 'chatgpt-account-id': t.accountId } : {}),
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return cached;
    const j = (await res.json()) as {
      plan_type?: string;
      email?: string;
      rate_limit?: { limit_reached?: boolean; primary_window?: Window | null; secondary_window?: Window | null };
    };
    const win = (w?: Window | null): CodexWindow | null =>
      w ? { percent: w.used_percent ?? 0, windowSeconds: w.limit_window_seconds ?? null, resetsAt: w.reset_at ? w.reset_at * 1000 : null } : null;
    const next: CodexUsage = {
      plan: j.plan_type ?? null,
      email: j.email ?? null,
      primary: win(j.rate_limit?.primary_window),
      secondary: win(j.rate_limit?.secondary_window),
      limitReached: Boolean(j.rate_limit?.limit_reached),
      at: Date.now(),
    };
    await save(slot, next);
    return next;
  } catch {
    return cached;
  }
}

export interface CodexAccountInfo {
  slot: number;
  email: string | null;
  plan: string | null;
  usage: CodexUsage | null;
  atLimit: boolean;
}

/** Every signed-in account with its usage (read now when `force`, else the cache). Never the tokens. */
export async function codexAccounts(force = false): Promise<CodexAccountInfo[]> {
  const out: CodexAccountInfo[] = [];
  for (const slot of await codexSlots()) {
    const t = await readTokens(slot);
    if (!t?.refreshToken) continue;
    const usage = force ? await codexUsage(true, slot) : ((await readCodexUsage(slot)) ?? (await codexUsage(false, slot)));
    out.push({ slot, email: t.email, plan: t.plan, usage, atLimit: codexAtLimit(usage) });
  }
  return out;
}

/**
 * The accounts in the order an image should try them: not at their limit
 * first, then the least used (the highest of its windows), the lowest slot on
 * a tie. Accounts at their limit stay at the end — a limit may have reset.
 */
export async function codexOrder(): Promise<number[]> {
  const list = await codexAccounts();
  const used = (u: CodexUsage | null) => Math.max(u?.primary?.percent ?? 0, u?.secondary?.percent ?? 0);
  return list.sort((a, b) => Number(a.atLimit) - Number(b.atLimit) || used(a.usage) - used(b.usage) || a.slot - b.slot).map((a) => a.slot);
}
