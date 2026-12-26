import { NextResponse } from 'next/server';
import { eq, inArray, count } from 'drizzle-orm';
import { db } from '@/lib/db';
import { jobs, runs } from '@/lib/db/schema';
import { accountInfo } from '@/lib/browser/chrome';
import { knownAccount, knownAccounts } from '@/lib/browser/known';
import { claudeStatus } from '@/lib/claudeCode/auth';
import { claudeBestUsage, type PlanWindow } from '@/lib/claudeCode/usage';
import { codexAccounts, type CodexAccountInfo } from '@/lib/codex/usage';
import { liveWorkers } from '@/lib/queue/heartbeat';
import { allHealth, healthRow } from '@/lib/accounts/health';
import { API_KEY_PROVIDERS, keyRows, type ApiKeyProvider } from '@/lib/keys';
import { listProxies, watchAssigned } from '@/lib/proxy/proxy';
import { isDesktop } from '@/lib/paths';

export const dynamic = 'force-dynamic';

export interface SystemIssue {
  key: string;
  level: 'error' | 'warn';
  text: string;
  /** Where to fix it. */
  href?: string;
}

/** Below this many credits left, Flow is about to stop (a Veo clip costs tens). */
const FLOW_LOW = 100;
/** A plan's window this full is worth a warning. */
const NEAR_LIMIT = 90;

const when = (ms: number | null | undefined) =>
  ms ? new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'later';

/** An account id (lib/accounts/health.ts) in words. */
function accountName(id: string, keyNames: Map<string, string>): string {
  const rest = id.slice(id.indexOf(':') + 1);
  if (id.startsWith('browser:')) return accountInfo(rest as Parameters<typeof accountInfo>[0]).name;
  if (id.startsWith('codex:')) return `ChatGPT · direct #${rest}`;
  if (id.startsWith('claude:')) return `Claude · plan #${rest}`;
  return keyNames.get(id) ?? 'An API key';
}

/**
 * From the shared account health and proxies: accounts that need signing in
 * again, a service whose every key is resting or refused, a proxy in use that
 * does not work.
 */
function accountIssues(): SystemIssue[] {
  const out: SystemIssue[] = [];
  const keyNames = new Map<string, string>();
  for (const provider of Object.keys(API_KEY_PROVIDERS) as ApiKeyProvider[]) {
    const rows = keyRows(provider);
    rows.forEach((r) => keyNames.set(r.accountId, `${API_KEY_PROVIDERS[provider].name} key ${r.label ?? `••••${r.last4}`}`));
    if (!rows.length) continue;
    const states = rows.map((r) => ({ r, h: healthRow(r.accountId) }));
    if (states.every(({ h }) => h.state !== 'ok')) {
      const back = states.map(({ h }) => (h.state === 'resting' ? h.until : null)).filter((u): u is number => Boolean(u));
      const soonest = back.length ? Math.min(...back) : null;
      out.push({
        key: `keys-${provider}`,
        level: 'error',
        text: `Every ${API_KEY_PROVIDERS[provider].name} key is ${soonest ? `resting — the first is back ${when(soonest)}` : 'off or refused'}: its jobs will fail.`,
        href: '/accounts?tab=keys',
      });
    }
  }
  for (const [id, h] of Object.entries(allHealth())) {
    if (h.needsLogin && !h.off)
      out.push({
        key: `login-${id}`,
        level: 'error',
        text: `${accountName(id, keyNames)} needs attention: ${h.needsLogin.reason}`,
        href: id.startsWith('key:') ? '/accounts?tab=keys' : '/accounts',
      });
  }
  // The banner is polled while any page is open: proxies in use get their IP checked again when due.
  watchAssigned();
  const { proxies, assign } = listProxies();
  for (const p of proxies) {
    const users = Object.entries(assign).filter(([, pid]) => pid === p.id);
    if (!users.length) continue;
    const names = users.map(([acc]) => accountName(acc, keyNames)).join(', ');
    if (p.check && !p.check.ok)
      out.push({ key: `proxy-${p.id}`, level: 'error', text: `Proxy "${p.name}" is not working; ${names} wait for it.`, href: '/settings?tab=proxies' });
    else if (p.sameAsOwn)
      out.push({
        key: `proxy-own-${p.id}`,
        level: 'error',
        text: `Proxy "${p.name}" shows this computer's own IP (${p.check?.ip}): it hides nothing for ${names}.`,
        href: '/settings?tab=proxies',
      });
    if (p.ipChange && !p.ipChange.acknowledged)
      out.push({
        key: `proxy-ip-${p.id}`,
        level: 'warn',
        text: `Proxy "${p.name}" changed IP (${p.ipChange.from} → ${p.ipChange.to}) at ${when(p.ipChange.at)}: ${names} now show a different IP. Rotating proxies make accounts jump — use a sticky/static one.`,
        href: '/settings?tab=proxies',
      });
  }
  return out;
}

/**
 * What would make work sit still without saying so: no worker running, an
 * account waiting on its holder (a notice to answer, no credits left), a plan
 * at or near its limit. Read by the banner at the top of every page
 * (components/SystemStatus.tsx).
 */
export async function GET() {
  const [live, [waitingRuns], [waitingJobs], flows, chatgpt, claude, claudeUsage, codexList] = await Promise.all([
    liveWorkers(),
    db
      .select({ n: count() })
      .from(runs)
      .where(inArray(runs.status, ['queued', 'approved', 'approved_plan'])),
    db.select({ n: count() }).from(jobs).where(eq(jobs.status, 'queued')),
    knownAccounts('flow'),
    knownAccount('chatgpt'),
    claudeStatus().catch(() => null),
    // Calls rotate over the Claude accounts: the one a call would use first is the one that counts.
    claudeBestUsage()
      .then((b) => b.usage)
      .catch(() => null),
    codexAccounts().catch(() => [] as CodexAccountInfo[]),
  ]);
  const waiting = waitingRuns.n + waitingJobs.n;
  const issues: SystemIssue[] = [];

  if (!live.length) {
    // Desktop starts the worker itself and again when it stops; elsewhere it is a terminal command.
    const hint = isDesktop()
      ? 'The app starts it again within seconds; if it stays stopped, quit and reopen the app (logs/worker.log).'
      : 'Start it in a terminal with npm run worker.';
    issues.push({
      key: 'worker',
      level: waiting ? 'error' : 'warn',
      text: waiting
        ? `No worker is running: ${waiting} ${waiting === 1 ? 'item is' : 'items are'} waiting. ${hint}`
        : `No worker is running: new runs will wait for it. ${hint}`,
    });
  }

  // Flow: every account. Jobs move to another account when one is out of
  // credits or waits on a notice, so one stuck account is a warning while
  // another can work, an error when none can.
  const signedIn = flows.filter((f) => f.known?.signedIn !== false);
  const left = (f: (typeof flows)[number]) => (f.known?.credits ? (f.known.credits.plan ?? 0) + (f.known.credits.extra ?? 0) : null);
  const working = signedIn.filter((f) => !f.known?.blocked && left(f) !== 0);
  for (const f of signedIn) {
    if (f.known?.blocked) {
      issues.push({
        key: `${f.account}-blocked`,
        level: working.length ? 'warn' : 'error',
        text: `${f.known.blocked.message}${flows.length > 1 ? ` (${accountInfo(f.account).name})` : ''}${working.length ? ' — jobs use the other Flow accounts meanwhile.' : ''}`,
        href: '/accounts',
      });
    }
  }
  const counted = signedIn.filter((f) => !f.known?.blocked && left(f) !== null);
  if (counted.length) {
    const total = counted.reduce((n, f) => n + (left(f) ?? 0), 0);
    const resets = counted.map((f) => f.known?.credits?.resets).find(Boolean);
    if (total === 0 && !working.length)
      issues.push({
        key: 'flow-credits',
        level: 'error',
        text: `Flow is out of credits on every account: Flow images and videos will fail.${resets ? ` ${resets}.` : ''}`,
        href: '/accounts',
      });
    else if (total < FLOW_LOW)
      issues.push({
        key: 'flow-credits',
        level: 'warn',
        text: `Flow is low on credits: ${total} left${flows.length > 1 ? ' across its accounts' : ''}.${resets ? ` ${resets}.` : ''}`,
        href: '/accounts',
      });
  }
  // A check waiting in a ChatGPT, Grok or Muse window (Flow's accounts are above).
  for (const kind of ['chatgpt', 'grok', 'meta'] as const)
    for (const { account, known } of await knownAccounts(kind))
      if (known?.blocked?.needsYou && !(account === 'chatgpt'))
        issues.push({ key: `${account}-blocked`, level: 'error', text: known.blocked.message, href: '/accounts' });
  if (chatgpt?.blocked) issues.push({ key: 'chatgpt-blocked', level: 'error', text: chatgpt.blocked.message, href: '/accounts' });

  // Claude · plan: the windows the last call (or Check) saw.
  if (claude?.signedIn && claudeUsage) {
    const windows: [string, PlanWindow | null][] = [
      ['5-hour', claudeUsage.fiveHour],
      ['weekly', claudeUsage.sevenDay],
    ];
    for (const [label, w] of windows) {
      if (!w?.percent || (w.resetsAt && w.resetsAt < Date.now())) continue;
      if (w.percent >= 100 || (claudeUsage.status === 'rejected' && label === '5-hour'))
        issues.push({
          key: `claude-${label}`,
          level: 'error',
          text: `Claude plan is at its ${label} limit until ${when(w.resetsAt)}: planning and the checks will fail until then.`,
          href: '/accounts',
        });
      else if (w.percent >= NEAR_LIMIT)
        issues.push({
          key: `claude-${label}`,
          level: 'warn',
          text: `Claude plan has used ${Math.round(w.percent)}% of its ${label} limit (resets ${when(w.resetsAt)}).`,
          href: '/accounts',
        });
    }
  }

  // ChatGPT · direct: its Codex windows. Images rotate over the accounts, so only all of them at (or near) the limit is worth saying.
  if (codexList.length) {
    const live = (a: CodexAccountInfo) => (a.usage?.primary && !(a.usage.primary.resetsAt && a.usage.primary.resetsAt < Date.now()) ? a.usage.primary : null);
    const many = codexList.length > 1 ? ` (all ${codexList.length} accounts)` : '';
    const soonest = Math.min(...codexList.map((a) => live(a)?.resetsAt ?? Infinity));
    if (codexList.every((a) => a.atLimit))
      issues.push({
        key: 'codex-limit',
        level: 'error',
        text: `ChatGPT · direct is at its limit${many} until ${when(Number.isFinite(soonest) ? soonest : null)}: its images will fail.`,
        href: '/accounts',
      });
    else if (codexList.every((a) => a.atLimit || (live(a)?.percent ?? 0) >= NEAR_LIMIT)) {
      const least = Math.min(...codexList.filter((a) => !a.atLimit).map((a) => live(a)?.percent ?? 0));
      issues.push({
        key: 'codex-limit',
        level: 'warn',
        text: `ChatGPT · direct has used ${Math.round(least)}% of its limit${many} (resets ${when(Number.isFinite(soonest) ? soonest : null)}).`,
        href: '/accounts',
      });
    }
  }

  issues.push(...accountIssues());

  return NextResponse.json({
    workers: live.map((w) => ({ id: w.id, role: w.role, busyWith: w.busyWith })),
    waiting,
    flowCredits: flows[0]?.known?.credits ?? null,
    issues,
  });
}
