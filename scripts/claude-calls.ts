/**
 * Which Claude tasks use up the plan: the call log (lib/claudeCode/callLog.ts)
 * summed per task, model and effort.
 *
 *   npx tsx scripts/claude-calls.ts            the last 24 hours
 *   npx tsx scripts/claude-calls.ts 72         the last 72 hours
 *   npx tsx scripts/claude-calls.ts 24 plan    only calls on the Claude plan (or: api)
 *
 * "usd" is Claude Code's list-price figure (plan calls only): not a bill, but
 * the best measure of how much of a plan window a call takes.
 */
import { readClaudeCalls, callLogFile } from '../lib/claudeCode/callLog';

const hours = Number(process.argv[2] ?? 24) || 24;
const via = process.argv[3] as 'plan' | 'api' | undefined;
const calls = readClaudeCalls(Date.now() - hours * 3600_000).filter((c) => !via || c.via === via);

if (!calls.length) {
  console.log(`No Claude calls in the last ${hours} h (${callLogFile()}).`);
  process.exit(0);
}

interface Row {
  key: string;
  calls: number;
  failed: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  side: number;
  usd: number;
  images: number;
  ms: number;
}
const rows = new Map<string, Row>();
for (const c of calls) {
  const key = `${c.task} · ${c.model.replace(/^claude-/, '')} · ${c.effort ?? '-'} · ${c.via}`;
  const r = rows.get(key) ?? { key, calls: 0, failed: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, side: 0, usd: 0, images: 0, ms: 0 };
  r.calls++;
  if (!c.ok) r.failed++;
  r.input += c.input;
  r.output += c.output;
  r.cacheRead += c.cacheRead;
  r.cacheWrite += c.cacheWrite;
  r.side += c.side ?? 0;
  r.usd += c.usd ?? 0;
  r.images += c.images;
  r.ms += c.ms;
  rows.set(key, r);
}

const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const sorted = [...rows.values()].sort((a, b) => b.usd - a.usd || b.input + b.cacheWrite - (a.input + a.cacheWrite));
const total = sorted.reduce((a, r) => a + r.usd, 0);

console.log(`Claude calls, last ${hours} h: ${calls.length} calls, ~$${total.toFixed(2)} at list price\n`);
console.table(
  sorted.map((r) => ({
    'task · model · effort · via': r.key,
    calls: r.failed ? `${r.calls} (${r.failed} failed)` : r.calls,
    'in/call': k(Math.round((r.input + r.cacheWrite + r.cacheRead) / r.calls)),
    'out/call': k(Math.round(r.output / r.calls)),
    'imgs/call': +(r.images / r.calls).toFixed(1),
    'cache w/r': `${k(r.cacheWrite)}/${k(r.cacheRead)}`,
    side: k(r.side),
    usd: +r.usd.toFixed(3),
    share: total ? `${Math.round((r.usd / total) * 100)}%` : '-',
    's/call': +(r.ms / r.calls / 1000).toFixed(1),
  })),
);
