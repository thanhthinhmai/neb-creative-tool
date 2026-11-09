import { NextResponse } from 'next/server';
import { readEvents } from '@/lib/accounts/events';
import { accountLabel } from '@/lib/accounts/service';
import { dayOf, lastDays, noteCredits, readUsage, syncStarts, type CreditReading } from '@/lib/accounts/usage';
import { accountInfo, type BrowserAccount } from '@/lib/browser/chrome';
import { knownAccounts } from '@/lib/browser/known';
import { claudeSlots } from '@/lib/claudeCode/auth';
import { readClaudeUsage } from '@/lib/claudeCode/usage';
import { codexSlots } from '@/lib/codex/auth';
import { readCodexUsage, type CodexWindow } from '@/lib/codex/usage';
import { API_KEY_PROVIDERS, keyRows, type ApiKeyProvider } from '@/lib/keys';

export const dynamic = 'force-dynamic';

/**
 * Settings › Usage: jobs per account and day, refusals, and each account's
 * last credit / percent reading, for the last 7 days (lib/accounts/usage.ts).
 * Reading it also merges the latest job starts and takes today's credit
 * reading from what each service last showed (no request to the services).
 */

/** The chart's series: plan accounts by kind (API keys count requests, a different unit, so they are not stacked with jobs). */
const KINDS = [
  { id: 'flow', label: 'Google Flow', match: (id: string) => id.startsWith('browser:flow') },
  { id: 'chatgpt', label: 'ChatGPT · browser', match: (id: string) => id.startsWith('browser:chatgpt') },
  { id: 'grok', label: 'Grok · browser', match: (id: string) => id.startsWith('browser:grok') },
  { id: 'codex', label: 'ChatGPT · direct', match: (id: string) => id.startsWith('codex:') },
  { id: 'claude', label: 'Claude · plan', match: (id: string) => id.startsWith('claude:') },
] as const;

const NEAR_PERCENT = 80;
const FLOW_LOW = 100;
const REFUSAL_KINDS = new Set(['rest', 'strike', 'needs-login']);

interface Row {
  id: string;
  label: string;
  kind: string;
  unit: 'jobs' | 'calls';
  today: number;
  week: number;
  spark: number[];
  refusals: number;
  reading: string | null;
  near: boolean;
}

const livePercent = (w: CodexWindow | null) => (w && !(w.resetsAt && w.resetsAt < Date.now()) ? w.percent : null);

export async function GET() {
  syncStarts();
  const days = lastDays(7);
  const today = dayOf(Date.now());

  // Accounts and today's reading of each (from the services' cached numbers).
  const accounts: { id: string; label: string; kind: string; unit: 'jobs' | 'calls'; reading: Omit<CreditReading, 'at'> | null }[] = [];
  for (const service of ['flow', 'chatgpt', 'grok'] as const) {
    for (const { account, known } of await knownAccounts(service)) {
      const c = known?.credits;
      const credits = c && (c.plan != null || c.extra != null) ? (c.plan ?? 0) + (c.extra ?? 0) : null;
      accounts.push({
        id: `browser:${account}`,
        label: accountInfo(account as BrowserAccount).name,
        kind: service,
        unit: 'jobs',
        reading: service === 'flow' && credits != null ? { credits } : null,
      });
    }
  }
  for (const slot of await codexSlots()) {
    const u = await readCodexUsage(slot);
    const ps = [livePercent(u?.primary ?? null), livePercent(u?.secondary ?? null)].filter((p): p is number => p != null);
    accounts.push({
      id: `codex:${slot}`,
      label: `ChatGPT · direct #${slot}`,
      kind: 'codex',
      unit: 'jobs',
      reading: ps.length ? { percent: Math.max(...ps) } : null,
    });
  }
  for (const slot of claudeSlots()) {
    const u = await readClaudeUsage(slot);
    if (!u && slot > 1) continue;
    accounts.push({
      id: `claude:${slot}`,
      label: `Claude · plan #${slot}`,
      kind: 'claude',
      unit: 'jobs',
      reading: u ? { percent: u.sevenDay?.percent ?? null, fiveHour: u.fiveHour?.percent ?? null } : null,
    });
  }
  for (const provider of Object.keys(API_KEY_PROVIDERS) as ApiKeyProvider[]) {
    for (const r of keyRows(provider)) {
      accounts.push({
        id: r.accountId,
        label: `${API_KEY_PROVIDERS[provider].name} · ${r.label ?? `••••${r.last4}`}`,
        kind: 'key',
        unit: 'calls',
        reading: null,
      });
    }
  }
  for (const a of accounts) if (a.reading) noteCredits(a.id, a.reading);

  const store = readUsage();
  // Accounts gone since but with counts in the window still show.
  const known = new Set(accounts.map((a) => a.id));
  for (const d of days)
    for (const id of Object.keys(store.days[d] ?? {}))
      if (!known.has(id)) {
        known.add(id);
        const kind = KINDS.find((k) => k.match(id))?.id ?? 'key';
        accounts.push({ id, label: `${accountLabel(id, 'Removed API key')} (removed)`, kind, unit: kind === 'key' ? 'calls' : 'jobs', reading: null });
      }

  const since = Date.now() - 7 * 86_400_000;
  const refusals = new Map<string, number>();
  for (const e of readEvents({ since, limit: 5000 })) if (REFUSAL_KINDS.has(e.kind)) refusals.set(e.account, (refusals.get(e.account) ?? 0) + 1);

  const count = (id: string, d: string, unit: 'jobs' | 'calls') => store.days[d]?.[id]?.[unit] ?? 0;
  const lastReading = (id: string): CreditReading | null => {
    for (const d of Object.keys(store.credits).sort().reverse()) if (store.credits[d][id]) return store.credits[d][id];
    return null;
  };

  const rows: Row[] = accounts.map((a) => {
    const spark = days.map((d) => count(a.id, d, a.unit));
    const r = lastReading(a.id);
    let reading: string | null = null;
    let near = false;
    if (r?.credits != null) {
      reading = `${r.credits.toLocaleString()} credits left`;
      near = r.credits < FLOW_LOW;
    } else if (r?.percent != null || r?.fiveHour != null) {
      reading = [r.percent != null ? `${Math.round(r.percent)}% week` : null, r.fiveHour != null ? `${Math.round(r.fiveHour)}% 5-hour` : null]
        .filter(Boolean)
        .join(' · ');
      near = Math.max(r.percent ?? 0, r.fiveHour ?? 0) >= NEAR_PERCENT;
    }
    return {
      id: a.id,
      label: a.label,
      kind: a.kind,
      unit: a.unit,
      today: count(a.id, today, a.unit),
      week: spark.reduce((s, n) => s + n, 0),
      spark,
      refusals: refusals.get(a.id) ?? 0,
      reading,
      near,
    };
  });

  const series = KINDS.map((k) => ({
    id: k.id,
    label: k.label,
    values: days.map((d) => rows.filter((r) => r.kind === k.id).reduce((s, r) => s + count(r.id, d, 'jobs'), 0)),
  }));
  const jobRows = rows.filter((r) => r.unit === 'jobs');
  const hasHistory = Object.keys(store.days).length > 0;

  return NextResponse.json({
    days,
    series,
    rows,
    tiles: {
      jobsToday: jobRows.reduce((s, r) => s + r.today, 0),
      jobsWeek: jobRows.reduce((s, r) => s + r.week, 0),
      callsWeek: rows.filter((r) => r.unit === 'calls').reduce((s, r) => s + r.week, 0),
      refusalsWeek: rows.reduce((s, r) => s + r.refusals, 0),
      nearLimit: rows.filter((r) => r.near).length,
    },
    hasHistory,
  });
}
