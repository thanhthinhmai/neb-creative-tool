import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { noteFailure, noteStrike } from '../accounts/health';
import { claudeAccounts, claudeConfigDir, claudeEnv, claudeExe, claudeId } from './auth';

/**
 * How much of the Claude plan's limits the app has used, and when they reset —
 * for the Accounts card and the status banner.
 *
 * Two sources, both from Claude Code itself:
 *   - every call through the plan (lib/claudeCode/structured.ts) carries a
 *     rate-limit event with the 5-hour and weekly windows: noted as it passes,
 *     free;
 *   - "Check" on the Accounts page asks Claude Code for its /usage data. The
 *     SDK marks that call experimental; when it fails the last noted event is
 *     shown instead.
 *
 * Kept per account: slot 1 in claude-plan-usage.json (as always), slot N in
 * claude-plan-usage-N.json. claudeOrder() ranks the accounts for a call.
 */

export interface PlanWindow {
  /** Percent of the window used, 0–100. */
  percent: number | null;
  /** When it resets, ms since the epoch. */
  resetsAt: number | null;
}

export interface ClaudePlanUsage {
  /** pro, max, team… when Claude Code says. */
  plan: string | null;
  fiveHour: PlanWindow | null;
  sevenDay: PlanWindow | null;
  /** allowed, allowed_warning (close to a limit) or rejected (at a limit), from the last call. */
  status: 'allowed' | 'allowed_warning' | 'rejected' | null;
  at: number;
}

const file = (slot = 1) => path.join(path.dirname(claudeConfigDir()), slot <= 1 ? 'claude-plan-usage.json' : `claude-plan-usage-${slot}.json`);

/** A slot's last known usage (slot 1 by default). */
export async function readClaudeUsage(slot = 1): Promise<ClaudePlanUsage | null> {
  try {
    return JSON.parse(await readFile(file(slot), 'utf8')) as ClaudePlanUsage;
  } catch {
    return null;
  }
}

async function save(slot: number, next: ClaudePlanUsage): Promise<void> {
  await mkdir(path.dirname(file(slot)), { recursive: true });
  await writeFile(file(slot), JSON.stringify(next, null, 2));
}

interface RateLimitInfo {
  status?: 'allowed' | 'allowed_warning' | 'rejected';
  resetsAt?: number;
  rateLimitType?: string;
  utilization?: number;
  unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number }>;
}

/**
 * The model family a weekly window holds for ("seven_day_opus" → "opus"); null
 * for the windows every model shares (five_hour, seven_day, overage).
 */
export function familyOfWindow(rateLimitType: string | undefined): string | null {
  return /^seven_day_(opus|sonnet|haiku)$/.exec(rateLimitType ?? '')?.[1] ?? null;
}

/** The model family of a model id ("claude-opus-5-5" → "opus"). */
export function claudeFamily(model: string): 'opus' | 'sonnet' | 'haiku' | null {
  return (/(opus|sonnet|haiku)/i.exec(model)?.[1]?.toLowerCase() as 'opus' | 'sonnet' | 'haiku' | undefined) ?? null;
}

/**
 * A refusal in a call's rate-limit event: the account rests until the
 * window's own reset time — only the model of a model-specific weekly window
 * (Opus's week used up leaves Sonnet usable). A refusal the last known usage
 * did not predict is also a strike (three in a minute rest it 15 minutes).
 */
function restOnRefusal(info: RateLimitInfo, slot: number, prev: ClaudePlanUsage | null): void {
  if (info.status !== 'rejected') return;
  const id = claudeId(slot);
  const model = familyOfWindow(info.rateLimitType);
  const reason = `Claude plan limit reached${info.rateLimitType ? ` (${info.rateLimitType.replace(/_/g, ' ')})` : ''}`;
  noteFailure(id, { kind: 'rate', reason, resetAt: info.resetsAt ? info.resetsAt * 1000 : null, model });
  if (!claudeAtLimit(prev)) noteStrike(id, reason, model);
}

/** A call's rate-limit event (utilization 0–1, reset in seconds), kept. Never throws. */
export async function noteClaudeRateLimit(info: RateLimitInfo, slot = 1): Promise<void> {
  try {
    const prev = await readClaudeUsage(slot);
    restOnRefusal(info, slot, prev);
    const win = (w?: { utilization?: number; resetsAt?: number }): PlanWindow | null =>
      w ? { percent: w.utilization != null ? Math.round(w.utilization * 1000) / 10 : null, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null } : null;
    const windows = info.unifiedWindows ?? (info.rateLimitType ? { [info.rateLimitType]: { utilization: info.utilization, resetsAt: info.resetsAt } } : {});
    await save(slot, {
      plan: prev?.plan ?? null,
      fiveHour: win(windows.five_hour) ?? prev?.fiveHour ?? null,
      sevenDay: win(windows.seven_day) ?? prev?.sevenDay ?? null,
      status: info.status ?? prev?.status ?? null,
      at: Date.now(),
    });
  } catch {
    // Only a display; a call must not fail over it.
  }
}

/** Ask Claude Code for the plan's usage now (its /usage data); the last noted usage when that fails. */
export async function checkClaudeUsage(slot = 1): Promise<ClaudePlanUsage | null> {
  const abort = new AbortController();
  // No message is ever sent: the session only answers the usage request.
  async function* idle(): AsyncIterable<SDKUserMessage> {
    await new Promise((resolve) => abort.signal.addEventListener('abort', resolve, { once: true }));
  }
  try {
    const q = query({
      prompt: idle(),
      options: {
        tools: [],
        settingSources: [],
        persistSession: false,
        abortController: abort,
        env: await claudeEnv(slot),
        pathToClaudeCodeExecutable: claudeExe(),
      },
    });
    const u = await Promise.race([
      q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 30_000)),
    ]);
    const win = (w?: { utilization: number | null; resets_at: string | null } | null): PlanWindow | null =>
      w ? { percent: w.utilization, resetsAt: w.resets_at ? Date.parse(w.resets_at) : null } : null;
    const prev = await readClaudeUsage(slot);
    const next: ClaudePlanUsage = {
      plan: u.subscription_type,
      fiveHour: u.rate_limits_available ? win(u.rate_limits?.five_hour) : null,
      sevenDay: u.rate_limits_available ? win(u.rate_limits?.seven_day) : null,
      status: prev?.status ?? null,
      at: Date.now(),
    };
    await save(slot, next);
    return next;
  } catch {
    return readClaudeUsage(slot);
  } finally {
    abort.abort();
  }
}

/** A window still running (not reset since it was read). */
const live = (w: PlanWindow | null | undefined): w is PlanWindow => Boolean(w && !(w.resetsAt && w.resetsAt < Date.now()));

/**
 * Is the account at a limit now, as last seen: a window at 100%, or the last
 * call refused ("rejected") with its window not reset yet. Without a reset
 * time, a refusal counts for an hour.
 */
export function claudeAtLimit(u: ClaudePlanUsage | null): boolean {
  if (!u) return false;
  const windows = [u.fiveHour, u.sevenDay].filter(live);
  if (windows.some((w) => (w.percent ?? 0) >= 100)) return true;
  if (u.status !== 'rejected') return false;
  if (windows.some((w) => w.resetsAt)) return true;
  // Every known window has reset since the refusal: usable again.
  if ([u.fiveHour, u.sevenDay].some((w) => w?.resetsAt)) return false;
  return Date.now() - u.at < 60 * 60_000;
}

/**
 * Mark an account refused after a call failed on its limit (for the card and
 * the banner), until a later call or Check says otherwise. The health rest is
 * set by the caller, which knows the model.
 */
export async function noteClaudeLimit(slot: number): Promise<void> {
  const prev = await readClaudeUsage(slot);
  await save(slot, { plan: prev?.plan ?? null, fiveHour: prev?.fiveHour ?? null, sevenDay: prev?.sevenDay ?? null, status: 'rejected', at: Date.now() }).catch(
    () => {},
  );
}

/**
 * The signed-in accounts in the order a call should try them: not at a limit
 * first, then the least used 5-hour window (then weekly), the lowest slot on a
 * tie. A second slot on the same Claude account is left out (it shares the
 * limits). Accounts at a limit stay at the end — a limit may have reset.
 */
export async function claudeOrder(): Promise<number[]> {
  const accounts = (await claudeAccounts()).filter((a) => a.signedIn && !a.sameAs);
  const usage = await Promise.all(accounts.map((a) => readClaudeUsage(a.slot)));
  const pct = (w: PlanWindow | null | undefined) => (live(w) ? (w.percent ?? 0) : 0);
  return accounts
    .map((a, i) => ({ slot: a.slot, u: usage[i], limit: claudeAtLimit(usage[i]) }))
    .sort((a, b) => Number(a.limit) - Number(b.limit) || pct(a.u?.fiveHour) - pct(b.u?.fiveHour) || pct(a.u?.sevenDay) - pct(b.u?.sevenDay) || a.slot - b.slot)
    .map((a) => a.slot);
}

/** The usage of the account a call would use first — what the status banner reports. */
export async function claudeBestUsage(): Promise<{ usage: ClaudePlanUsage | null; accounts: number; usable: number }> {
  const order = await claudeOrder();
  // Accounts that are off, need signing in again or rest after a refusal take no call: their numbers say nothing
  // about what the next call meets (an account only waiting for its pace still counts).
  const { blockedReason } = await import('../accounts/health');
  const live = order.filter((s) => {
    const b = blockedReason(`claude:${s}`);
    return !b || b.kind === 'pace';
  });
  const all = await Promise.all(live.map((s) => readClaudeUsage(s)));
  return { usage: all[0] ?? null, accounts: order.length, usable: all.filter((u) => !claudeAtLimit(u)).length };
}
