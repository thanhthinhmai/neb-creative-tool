// How the Flow API path is doing since a moment (default: the worker's start), per account — to decide when
// FLOW_SLOTS can go from 2 to 5. Reads only: account-health.json (starts), account-events.jsonl (flags, rests),
// accounts.json (credits, blocked), the jobs table (failures by cause).
//   npx tsx --env-file=.env.local scripts/qc-arena/flow-watch.ts [sinceISO]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pool } from '../../lib/db';
import { profileDir } from '../../lib/browser/chrome';
import { atOnce } from '../../lib/accounts/atOnce';

const dir = path.dirname(profileDir('flow'));
const read = <T>(f: string, d: T): T => {
  try {
    return JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as T;
  } catch {
    return d;
  }
};

function cause(e: string): string {
  if (/unusual activity/i.test(e)) return 'unusual activity';
  if (/not enough credits|out of credits/i.test(e)) return 'credits';
  if (/prominent people/i.test(e)) return 'prominent people';
  if (/content policy|policy|violat/i.test(e)) return 'policy';
  if (/too many jobs at once/i.test(e)) return 'concurrent limit';
  if (/would not download/i.test(e)) return 'download';
  if (/resting|busy|No .+ account/i.test(e)) return 'accounts busy/resting';
  if (/generation failed/i.test(e)) return 'generation failed';
  if (/Cancelled/i.test(e)) return 'cancelled';
  return e.slice(0, 60);
}

(async () => {
  const workerStart = await pool
    .query<{ at: Date }>(`select min(started_at) as at from workers where beat_at > now() - interval '2 minutes' and role = 'worker'`)
    .then((r) => r.rows[0]?.at ?? null)
    .catch(() => null);
  const since = process.argv[2] ? new Date(process.argv[2]) : (workerStart ?? new Date(Date.now() - 6 * 3600_000));
  const t = since.getTime();
  console.log(`Flow since ${since.toLocaleString()} (now ${new Date().toLocaleString()}), FLOW_SLOTS=${atOnce('flowSlots')}`);

  const health = read<Record<string, { starts?: number[]; rest?: { until: number; reason: string } | null; off?: boolean }>>('account-health.json', {});
  const known = read<Record<string, { credits?: { plan: number | null; extra: number | null } | null; blocked?: { message: string } | null; flags?: { count: number } | null }>>('accounts.json', {});
  const events = readFileSync(path.join(dir, 'account-events.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { at: number; account: string; kind: string; text: string })
    .filter((e) => e.at >= t && e.account.startsWith('browser:flow'));

  for (const id of Object.keys(health).filter((k) => k.startsWith('browser:flow')).sort()) {
    const acc = id.slice('browser:'.length);
    const h = health[id];
    const starts = (h.starts ?? []).filter((s) => s >= t).length;
    const flags = events.filter((e) => e.account === id && /unusual activity/i.test(e.text) && e.kind === 'rest').length;
    const credits = known[acc]?.credits;
    const rest = h.rest && h.rest.until > Date.now() ? `resting until ${new Date(h.rest.until).toLocaleTimeString()} (${h.rest.reason.slice(0, 60)})` : 'not resting';
    console.log(
      `${acc.padEnd(7)} starts ${String(starts).padStart(3)} | flags ${flags} | ${rest}${h.off ? ' | OFF' : ''} | credits ${credits ? (credits.plan ?? 0) + (credits.extra ?? 0) : '?'}${known[acc]?.blocked ? ` | blocked: ${known[acc]!.blocked!.message.slice(0, 70)}` : ''}`,
    );
  }
  for (const e of events.filter((x) => x.kind !== 'rest' || !/unusual/i.test(x.text)).slice(-6)) console.log(`  event ${new Date(e.at).toLocaleTimeString()} ${e.account.slice(8)} ${e.kind}: ${e.text.slice(0, 110)}`);

  const { rows } = await pool.query<{ status: string; error: string | null; payload: Record<string, unknown> }>(
    `select status, error, payload from jobs where created_at >= $1 and kind in ('regenerate_segment','create_clip')`,
    [since],
  );
  const flowJobs = rows.filter((r) => /flow/i.test(JSON.stringify(r.payload)) || /flow/i.test(r.error ?? ''));
  const by: Record<string, number> = {};
  for (const r of flowJobs) if (r.status === 'failed') by[cause(r.error ?? '')] = (by[cause(r.error ?? '')] ?? 0) + 1;
  console.log(`jobs (Flow-related): ${flowJobs.length} — done ${flowJobs.filter((r) => r.status === 'done').length}, failed ${flowJobs.filter((r) => r.status === 'failed').length}${Object.keys(by).length ? ` (${Object.entries(by).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}, other ${flowJobs.filter((r) => !['done', 'failed'].includes(r.status)).length}`);
  await pool.end();
  process.exit(0);
})().catch(async (e) => {
  console.error('FAIL', e instanceof Error ? e.message : e);
  await pool.end().catch(() => {});
  process.exit(1);
});
