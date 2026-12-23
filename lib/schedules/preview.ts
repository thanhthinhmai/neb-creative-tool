import { and, eq } from 'drizzle-orm';
import { db } from '../db';
import { scheduleProposals, schedules, socialTemplates, type ScheduleKind } from '../db/schema';
import { channelName } from '../channels/format';
import { estimateBatch } from '../social/batch';
import { resolveProducts } from '../products/store';
import { assignProducts } from '../products/match';
import { cleanConfig, inTurn, SCHEDULE_KINDS, type BatchConfig, type CloneConfig, type ScanConfig } from './types';
import { cleanTiming, describeTiming, firstRun, nextRun } from './when';
import { allowanceNow } from './limits';
import { pickOutliers, scanTargets } from './run';
import { ScheduleError } from './errors';
import { listTerms } from '../trends/store';
import { defaultTz } from './store';

/**
 * Dry run (/schedules): what a schedule would do at its next time, from what is
 * known now, without scanning, making or paying for anything. Works on a saved
 * schedule, on one being edited (its saved state: the turn, the outliers offered)
 * and on a new one.
 */

export interface Preview {
  when: string;
  /** Its next times (ISO), from now or from the end of its pause. */
  next: string[];
  summary: string;
  items: { title: string; detail?: string; href?: string }[];
  notes: string[];
  /** Credits the run would cost, frames and videos (videos only after a person approves the frames); null: not known before. */
  credits: number | null;
}

const NO_ID = '00000000-0000-0000-0000-000000000000';
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const x10 = (n: number | null) => Math.round((n ?? 0) * 10) / 10;

export async function previewSchedule(brandId: string, input: { id?: unknown; kind?: unknown; timing?: unknown; config?: unknown }, now = new Date()): Promise<Preview> {
  let saved: typeof schedules.$inferSelect | null = null;
  if (input.id) {
    const id = String(input.id);
    if (/^[0-9a-f-]{36}$/i.test(id)) [saved] = await db.select().from(schedules).where(and(eq(schedules.id, id), eq(schedules.brandId, brandId)));
    if (!saved) throw new ScheduleError(404, 'That schedule is gone — reload the page.');
  }
  const kind = saved?.kind ?? SCHEDULE_KINDS.find((k) => k === input.kind);
  if (!kind) throw new ScheduleError(400, 'Pick what it does first.');
  const wrap = <T>(f: () => T): T => {
    try {
      return f();
    } catch (err) {
      throw new ScheduleError(400, err instanceof Error ? err.message : String(err));
    }
  };
  const timing = wrap(() => cleanTiming(input.timing ?? saved?.timing, saved?.timing.tz || defaultTz()));
  const config = wrap(() => cleanConfig(kind as ScheduleKind, input.config ?? saved?.config));
  const s = { id: saved?.id ?? NO_ID, brandId, name: saved?.name ?? '', state: saved?.state ?? {}, timing, createdBy: saved?.createdBy ?? null } as typeof schedules.$inferSelect;

  const paused = saved?.pausedUntil && saved.pausedUntil > now ? saved.pausedUntil : null;
  let at = paused ? firstRun(timing, now, paused) : nextRun(timing, now, timing.mode === 'every' ? (saved?.lastRunAt ?? null) : null);
  const next = [at.toISOString()];
  for (let i = 0; i < 2; i++) {
    at = nextRun(timing, at, at);
    next.push(at.toISOString());
  }
  const notes: string[] = [];
  if (paused) notes.push(`Paused until ${paused.toLocaleString('en-GB', { timeZone: timing.tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}: it does not run by the clock before then.`);
  if (saved && !saved.enabled) notes.push('It is off: it runs by the clock only once you turn it on.');
  const base = { when: describeTiming(timing), next, notes };

  if (kind === 'scan') {
    const c = config as ScanConfig;
    const picked = await scanTargets(brandId, c);
    if (c.terms) {
      const terms = await listTerms(brandId);
      const reqs = terms.reduce((n, t) => n + t.platforms.length, 0);
      notes.push(terms.length ? `It also searches ${plural(terms.length, 'keyword')} on Trends: ${plural(reqs, 'ScrapeCreators credit')}.` : 'Search keywords is ticked, but no keyword is followed on Trends yet.');
      const ready = c.ready;
      notes.push(ready ? `Then Claude watches the next videos in line, each once, to keep ${plural(ready, 'video')} ready to clone on Trends.` : 'Ready to clone is off: no video is watched for it.');
    }
    return {
      ...base,
      summary: picked.length ? `It would scan ${plural(picked.length, 'channel')}: their newest videos and numbers.` : 'No channel matches it: it would do nothing.',
      items: picked.slice(0, 50).map((ch) => ({ title: channelName(ch), detail: `${ch.platform} · ${ch.kind === 'own' ? 'ours' : 'competitor'}`, href: `/channels/${ch.id}` })),
      credits: null,
    };
  }

  if (kind === 'batch') {
    const c = config as BatchConfig;
    const [t] = await db.select({ id: socialTemplates.id, name: socialTemplates.name }).from(socialTemplates).where(and(eq(socialTemplates.id, c.templateId), eq(socialTemplates.brandId, brandId)));
    if (!t) return { ...base, summary: 'Its template was deleted: it would fail. Pick another template.', items: [], credits: null };
    const want = Math.min(c.perRun, c.products.length);
    const allow = await allowanceNow(s, want, c, now);
    if (!allow.n) return { ...base, summary: `It would be held back: ${allow.why}`, items: [], credits: 0 };
    const turn = inTurn(await resolveProducts(brandId, c.products), Number(s.state.next ?? 0), allow.n);
    const est = await estimateBatch(t.id, turn.picked.length);
    if (allow.why) notes.push(`Only ${allow.n} of ${want}: ${allow.why}.`);
    notes.push('Each video stops at its frame review: only the frames are drawn until you approve them, unless Autopilot (Settings › QC & auto-fix) approves its frames once they all pass QC.');
    return {
      ...base,
      summary: `It would start ${plural(turn.picked.length, 'video')} from “${t.name}”.`,
      items: turn.picked.map((p) => ({ title: p.productName || p.link, detail: [p.link, p.tags?.length ? `tags: ${p.tags.join(', ')}` : ''].filter(Boolean).join(' · '), href: p.link })),
      credits: est.total,
    };
  }

  const c = config as CloneConfig;
  if (c.scanFirst) notes.push(`It ${[c.fromChannels !== false ? 'scans those competitors' : '', c.fromTerms ? 'searches those keywords' : ''].filter(Boolean).join(' and ')} first; this dry run uses the numbers read last.`);
  if (saved) {
    const open = await db.select({ id: scheduleProposals.id }).from(scheduleProposals).where(and(eq(scheduleProposals.scheduleId, saved.id), eq(scheduleProposals.status, 'open')));
    if (open.length) notes.push(`${plural(open.length, 'outlier')} it found before still ${open.length === 1 ? 'waits' : 'wait'} for your pick at the top of Schedules; they are not offered again.`);
  }
  const found = await pickOutliers(s, c, now);
  if (!found.length) return { ...base, summary: `No new outlier of ×${c.minScore} or more posted in the last ${plural(c.withinDays, 'day')}: it would do nothing now.`, items: [], credits: 0 };
  const list = await resolveProducts(brandId, c.products);
  const describe = (vs: typeof found) => {
    const { picks } = assignProducts(vs.map((v) => v.title), list, Number(s.state.next ?? 0), c.match !== 'turn');
    return vs.map((v, i) => {
      const p = list[picks[i].index];
      const why = picks[i].tags.length ? `matches “${picks[i].tags.join('”, “')}”` : 'next in turn';
      return { title: `${v.handle} ×${x10(v.score)} · ${v.title.slice(0, 80) || v.url}`, detail: `for ${p?.productName || p?.link || '—'} (${why})`, href: v.url };
    });
  };
  if (c.pick) {
    const offer = found.slice(0, c.perRun);
    return { ...base, summary: `It would offer ${plural(offer.length, 'outlier')} for your pick. Nothing is made or paid for until you press Clone.`, items: describe(offer), credits: 0 };
  }
  const allow = await allowanceNow(s, Math.min(c.perRun, found.length), c, now);
  if (!allow.n) return { ...base, summary: `It would be held back: ${allow.why}`, items: [], credits: 0 };
  if (allow.why) notes.push(`Only ${allow.n}: ${allow.why}.`);
  notes.push('A clone’s cost is known once its video is read. Each stops at its frame review, unless Autopilot (Settings › QC & auto-fix) approves its frames once they all pass QC.');
  return { ...base, summary: `It would clone ${plural(allow.n, 'outlier')} at once.`, items: describe(found.slice(0, allow.n)), credits: null };
}
