/**
 * Problems of a running QC arena, for the Telegram watcher: checked every
 * minute, each one sent once (until it changes or an hour passes).
 *
 *   - no worker beating (closed, crashed) — nothing would be made
 *   - the database not answering
 *   - generations failing (grouped by cause: Flow refusal, flagged account, busy accounts, …)
 *   - an account resting / needing sign-in / every account resting (account-events.jsonl)
 *   - the auto-fix stopping a run before it delivered, and why
 *   - the agent / Claude session failing (its log)
 *   - nothing made for 30 minutes while an arm is working
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../../lib/db';
import { jobs, runs, workers } from '../../lib/db/schema';
import { profileDir } from '../../lib/browser/chrome';

const sent = new Map<string, number>();
const HOUR = 3_600_000;
let since = new Date();
let eventsFrom = Date.now();
let lastActivity = Date.now();
const logOffsets = new Map<string, number>();
const waitingSince = new Map<string, number>();

function once(key: string, text: string, out: string[]) {
  const at = sent.get(key);
  if (at && Date.now() - at < HOUR) return;
  sent.set(key, Date.now());
  out.push(text);
}

/** A failure's cause in a few words. */
function cause(error: string): string {
  if (/unusual activity/i.test(error)) return 'Flow nghi là bot ("unusual activity") — tài khoản tự nghỉ 24 giờ';
  if (/prominent people/i.test(error)) return 'Flow từ chối "prominent people" (sợ giống người nổi tiếng)';
  if (/account is busy \(pace\)|account is resting|No .+ account can be used/i.test(error)) return 'mọi tài khoản đang bận/nghỉ — đang chờ, không tính lượt';
  if (/No eligible video accounts|video limit reached|Usage limit/i.test(error)) return 'Grok hết lượt / không có tài khoản';
  if (/reference frame unchanged/i.test(error)) return 'mô hình vẽ ảnh trả về nguyên khung mẫu';
  if (/Out of tries/i.test(error)) return 'shot đã dùng hết 10 lần tạo';
  if (/worker stopped/i.test(error)) return 'worker dừng giữa chừng';
  return error.replace(/\s+/g, ' ').slice(0, 140);
}

export async function checkIncidents(group: string | null, logFiles: string[]): Promise<string[]> {
  const out: string[] = [];
  // The database.
  try {
    await db.execute(sql`select 1`);
  } catch (err) {
    once('db', `⚠️ Database không trả lời: ${err instanceof Error ? err.message.slice(0, 120) : err}`, out);
    return out;
  }
  // Workers.
  const beats = await db.select().from(workers);
  const alive = beats.filter((w) => Date.now() - w.beatAt.getTime() < 90_000);
  if (!alive.length) once('worker', '⚠️ Không có worker nào đang chạy (cửa sổ worker bị tắt hoặc treo) — không làm được ảnh/video. Mở lại: npm run worker', out);
  else sent.delete('worker');
  if (!group) return out;

  const arena = (await db.select({ id: runs.id, q: runs.qcRounds, name: runs.name }).from(runs)).filter((r) => r.q?.arena?.group === group && r.q.arena.arm !== 'base');
  const ids = arena.map((r) => r.id);
  const armOf = (id: string) => ({ app: '① QC app', agent: '② QC app + agent', skill: '③ QC app + Claude' })[arena.find((r) => r.id === id)?.q?.arena?.arm as 'app'] ?? id.slice(0, 8);
  if (ids.length) {
    // Failed generations since the last look, by cause.
    const failed = await db.select().from(jobs).where(and(inArray(jobs.runId, ids), eq(jobs.status, 'failed'), gt(jobs.finishedAt, since)));
    const byCause = new Map<string, string[]>();
    for (const j of failed) {
      const c = cause(j.error ?? '');
      byCause.set(c, [...(byCause.get(c) ?? []), armOf(j.runId)]);
    }
    for (const [c, arms] of byCause) {
      // Waiting for a busy account is expected and handled: reported once an hour.
      once(`fail|${c}`, `⚠️ ${arms.length} lượt tạo lỗi — ${c} (${[...new Set(arms)].join(', ')})`, out);
    }
    // Activity, for the stall check.
    const recent = await db.select({ id: jobs.id }).from(jobs).where(and(inArray(jobs.runId, ids), gt(jobs.createdAt, new Date(Date.now() - 30 * 60_000)))).limit(1);
    const working = arena.some((r) => r.q?.autoFix?.state === 'working');
    if (recent.length) lastActivity = Date.now();
    if (working && Date.now() - lastActivity > 30 * 60_000) once('stall', '⚠️ 30 phút không có lượt tạo nào mới trong khi nhánh đang chạy — có thể bị treo.', out);
    // Waiting on resting accounts with nothing running (the stall the job clock does not see).
    for (const r of arena) {
      const a = r.q?.autoFix;
      if (a?.state === 'working' && /waiting for a free account/.test(a.note ?? '')) {
        if (!waitingSince.has(r.id)) waitingSince.set(r.id, Date.now());
        if (Date.now() - waitingSince.get(r.id)! > 30 * 60_000) once(`wait|${r.id}`, `⚠️ ${armOf(r.id)}: 30 phút chỉ chờ tài khoản rảnh (${a.note}) — mọi tài khoản đang nghỉ; driver sẽ dừng nhánh này và chuyển tiếp.`, out);
      } else waitingSince.delete(r.id);
    }
    // The auto-fix stopped a run before delivering.
    for (const r of arena) {
      const a = r.q?.autoFix;
      if (a?.state === 'stopped') once(`stopped|${r.id}|${a.note ?? ''}`, `⛔ ${armOf(r.id)}: auto-fix dừng trước khi xong video — ${(a.note ?? '').slice(0, 300)}`, out);
    }
  }
  since = new Date();

  // Accounts (the app's own event log).
  try {
    const file = path.join(path.dirname(profileDir('flow')), 'account-events.jsonl');
    const lines = (await readFile(file, 'utf8')).trim().split('\n').slice(-200);
    for (const l of lines) {
      const e = JSON.parse(l) as { at: number; account: string; kind: string; text: string };
      if (e.at <= eventsFrom) continue;
      if (['needs-login', 'strike', 'proxy-down'].includes(e.kind) || (e.kind === 'rest' && /unusual|flag|limit|quota/i.test(e.text)))
        once(`acct|${e.account}|${e.kind}|${e.text.slice(0, 60)}`, `⚠️ Tài khoản ${e.account.replace('browser:', '')}: ${e.text.slice(0, 200)}`, out);
      if (e.kind === 'all-resting' && !/busy \(pace\)/.test(e.text)) once(`allrest|${e.text.slice(0, 40)}`, `⚠️ ${e.text.slice(0, 200)}`, out);
    }
    eventsFrom = Date.now();
  } catch {
    /* no events yet */
  }

  // The agent / Claude sessions' logs.
  for (const f of logFiles) {
    const text = await readFile(f, 'utf8').catch(() => '');
    const from = logOffsets.get(f) ?? text.length;
    logOffsets.set(f, text.length);
    const fresh = text.slice(from);
    for (const m of fresh.matchAll(/^\[[^\]]+\] (error: .*|result: error.*)$/gm)) once(`log|${f}|${m[1].slice(0, 80)}`, `⚠️ ${path.basename(f)}: ${m[1].slice(0, 250)}`, out);
  }
  return out;
}
