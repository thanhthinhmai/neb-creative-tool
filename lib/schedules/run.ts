import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db';
import { channels, channelVideos, scheduleRuns, schedules, socialProjects, socialTemplates } from '../db/schema';
import { listChannels, scanChannelNow } from '../channels/store';
import { estimateBatch, startBatch, startImport } from '../social/batch';
import { inTurn, type BatchConfig, type CloneConfig, type ScanConfig } from './types';

/**
 * Running one schedule (lib/schedules/engine.ts at its time, or Run now):
 * a schedule_runs row says how it went and links the batch it started.
 * Never throws: a failure is written on the run.
 */

type Schedule = typeof schedules.$inferSelect;
type Outcome = { status: 'ok' | 'failed' | 'skipped'; message: string; batchId?: string | null; state?: Record<string, unknown> };

/** A schedule running right now in this process: never twice at once. */
const busy = new Set<string>();
export const isRunning = (id: string) => busy.has(id);

const day = (d = new Date()) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

async function runScan(s: Schedule): Promise<Outcome> {
  const c = s.config as unknown as ScanConfig;
  const all = await listChannels(s.brandId);
  const picked = c.channelIds.length
    ? all.filter((x) => c.channelIds.includes(x.id))
    : all.filter((x) => (c.scope === 'all' || x.kind === c.scope) && (!c.platforms.length || c.platforms.includes(x.platform)));
  if (!picked.length) return { status: 'skipped', message: 'No channel matches this schedule.' };
  const failed: string[] = [];
  for (const ch of picked) {
    const r = await scanChannelNow(ch.id);
    if (!r.ok) failed.push(`${ch.handle}: ${r.error ?? 'failed'}`);
  }
  const ok = picked.length - failed.length;
  const head = `Scanned ${picked.length} channel${picked.length === 1 ? '' : 's'}: ${ok} read${failed.length ? `, ${failed.length} failed` : ''}.`;
  return { status: ok ? 'ok' : 'failed', message: [head, ...failed.slice(0, 5)].join('\n').slice(0, 2000) };
}

async function runBatch(s: Schedule): Promise<Outcome> {
  const c = s.config as unknown as BatchConfig;
  const [t] = await db.select({ id: socialTemplates.id, name: socialTemplates.name }).from(socialTemplates).where(and(eq(socialTemplates.id, c.templateId), eq(socialTemplates.brandId, s.brandId)));
  if (!t) return { status: 'failed', message: 'Its template was deleted: pick another one.' };
  const turn = inTurn(c.products, Number(s.state.next ?? 0), Math.min(c.perRun, c.products.length));
  const est = await estimateBatch(t.id, turn.picked.length);
  const { batchId } = await startBatch({
    brandId: s.brandId,
    templateId: t.id,
    name: `${s.name} · ${day()}`.slice(0, 140),
    items: turn.picked.map((p) => ({ productName: p.productName, link: p.link, photos: [], channelIds: c.channelIds })),
    options: { adKind: c.adKind },
    estimateTotal: est.total,
    createdBy: s.createdBy,
  });
  return {
    status: 'ok',
    message: `Started ${turn.picked.length} video${turn.picked.length === 1 ? '' : 's'} from “${t.name}”: ${turn.picked.map((p) => p.productName || p.link).join(', ')}. Each stops at its frame review.`,
    batchId,
    state: { ...s.state, next: turn.next },
  };
}

/** Competitors' outliers worth cloning now: newest score first, none cloned before. */
export async function pickOutliers(s: Schedule, c: CloneConfig, now = new Date()) {
  const since = new Date(now.getTime() - c.withinDays * 86_400_000);
  const rows = await db
    .select({ url: channelVideos.url, title: channelVideos.title, score: channelVideos.score, handle: channels.handle })
    .from(channelVideos)
    .innerJoin(channels, eq(channels.id, channelVideos.channelId))
    .where(
      and(
        eq(channels.brandId, s.brandId),
        eq(channels.kind, 'competitor'),
        c.sourceIds.length ? inArray(channels.id, c.sourceIds) : sql`true`,
        isNotNull(channelVideos.score),
        gte(channelVideos.score, c.minScore),
        gte(sql`coalesce(${channelVideos.publishedAt}, ${channelVideos.firstSeenAt})`, since),
      ),
    )
    .orderBy(desc(channelVideos.score))
    .limit(200);
  const done = new Set((Array.isArray(s.state.cloned) ? s.state.cloned : []).map(String));
  const urls = rows.map((r) => r.url);
  if (urls.length) {
    const made = await db.select({ u: socialProjects.sourceUrl }).from(socialProjects).where(and(eq(socialProjects.brandId, s.brandId), inArray(socialProjects.sourceUrl, urls)));
    for (const m of made) if (m.u) done.add(m.u);
  }
  return rows.filter((r) => !done.has(r.url));
}

async function runClone(s: Schedule): Promise<Outcome> {
  const c = s.config as unknown as CloneConfig;
  if (c.scanFirst) {
    const all = await listChannels(s.brandId, 'competitor');
    for (const ch of all.filter((x) => !c.sourceIds.length || c.sourceIds.includes(x.id))) await scanChannelNow(ch.id);
  }
  const fresh = (await pickOutliers(s, c)).slice(0, c.perRun);
  if (!fresh.length) return { status: 'skipped', message: `No new outlier of ×${c.minScore} or more posted in the last ${c.withinDays} day${c.withinDays === 1 ? '' : 's'}.` };
  const turn = inTurn(c.products, Number(s.state.next ?? 0), fresh.length);
  const { batchId } = await startImport({
    brandId: s.brandId,
    name: `${s.name} · ${day()}`.slice(0, 140),
    rows: fresh.map((v, i) => ({
      videoLink: v.url,
      productName: turn.picked[i].productName,
      productLink: turn.picked[i].link,
      photoLinks: [],
      adKind: c.adKind,
      name: `${turn.picked[i].productName || 'Clone'} · ${v.handle} ×${Math.round((v.score ?? 0) * 10) / 10}`.slice(0, 140),
      brief: '',
      facts: '',
      imageModel: null,
      videoModel: null,
      // Never approved on anyone's behalf: each run stops at its frame review.
      autoApprove: false,
      channelIds: c.channelIds,
    })),
    options: { autoApprove: 'no' },
    createdBy: s.createdBy,
  });
  const cloned = [...fresh.map((v) => v.url), ...(Array.isArray(s.state.cloned) ? s.state.cloned.map(String) : [])].slice(0, 500);
  return {
    status: 'ok',
    message: `Cloning ${fresh.length} outlier${fresh.length === 1 ? '' : 's'}: ${fresh.map((v) => `${v.handle} ×${Math.round((v.score ?? 0) * 10) / 10}`).join(', ')}. Each stops at its frame review.`,
    batchId,
    state: { ...s.state, next: turn.next, cloned },
  };
}

/** Run a schedule now; returns its run's id, or null when it is already running. */
export async function runSchedule(id: string, trigger: 'clock' | 'now' | 'missed', opts: { skip?: string } = {}): Promise<string | null> {
  if (busy.has(id)) return null;
  const [s] = await db.select().from(schedules).where(eq(schedules.id, id));
  if (!s) return null;
  busy.add(id);
  const [r] = await db.insert(scheduleRuns).values({ scheduleId: id, trigger, status: opts.skip ? 'skipped' : 'running', message: opts.skip ?? null, finishedAt: opts.skip ? new Date() : null }).returning({ id: scheduleRuns.id });
  if (opts.skip) {
    busy.delete(id);
    return r.id;
  }
  void (async () => {
    let out: Outcome;
    try {
      out = s.kind === 'scan' ? await runScan(s) : s.kind === 'batch' ? await runBatch(s) : await runClone(s);
    } catch (err) {
      out = { status: 'failed', message: err instanceof Error ? err.message : String(err) };
    }
    try {
      await db.update(scheduleRuns).set({ status: out.status, message: out.message, batchId: out.batchId ?? null, finishedAt: new Date() }).where(eq(scheduleRuns.id, r.id));
      if (out.state) await db.update(schedules).set({ state: out.state, updatedAt: new Date() }).where(eq(schedules.id, id));
    } catch {
      /* the database went away: the run stays "running" until the next start tidies it */
    } finally {
      busy.delete(id);
    }
  })();
  return r.id;
}
