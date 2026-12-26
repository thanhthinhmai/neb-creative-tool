import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db';
import { channels, channelVideos, scheduleProposals, scheduleRuns, schedules, socialProjects, socialTemplates, trendTerms, trendVideos } from '../db/schema';
import { watchPairs } from '../sales/watch';
import { lookAtNew } from '../trends/look';
import { pairsNow } from '../sales/withTrends';
import { scanAllTerms } from '../trends/store';
import { listChannels, scanChannelNow } from '../channels/store';
import { estimateBatch, startBatch, startImport } from '../social/batch';
import { notifyEvent, type AccountEventKind } from '../notify';
import { inTurn, type BatchConfig, type CloneConfig, type ScanConfig } from './types';
import { allowanceNow } from './limits';
import { resolveProducts, type ProductRef } from '../products/store';
import { assignProducts } from '../products/match';
import { isImageLink } from '../social/importFile';

/**
 * Running one schedule (lib/schedules/engine.ts at its time, or Run now):
 * a schedule_runs row says how it went and links the batch it started, and a
 * notice goes out (Settings › Notifications, group Schedules) when it failed or
 * was held back, when outliers wait for a pick, or (off by default) when it ran.
 * A batch or a clone first checks its limits (lib/schedules/limits.ts).
 * Never throws: a failure is written on the run.
 */

type Schedule = typeof schedules.$inferSelect;
type Outcome = {
  status: 'ok' | 'failed' | 'skipped';
  message: string;
  batchId?: string | null;
  state?: Record<string, unknown>;
  /** The notice it is worth: none for "nothing to do". */
  notice?: AccountEventKind | null;
  /** Where the notice leads; Schedules when not given. */
  page?: string;
};

/** A schedule running right now in this process: never twice at once. */
const busy = new Set<string>();
export const isRunning = (id: string) => busy.has(id);

const day = (d = new Date()) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const x10 = (n: number | null) => Math.round((n ?? 0) * 10) / 10;

/** The channels a scan schedule reads. */
export async function scanTargets(brandId: string, c: ScanConfig) {
  const all = await listChannels(brandId);
  return c.channelIds.length
    ? all.filter((x) => c.channelIds.includes(x.id))
    : all.filter((x) => (c.scope === 'all' || x.kind === c.scope) && (!c.platforms.length || c.platforms.includes(x.platform)));
}

/** After a search: the video and product pairs ready on Trends that were not told of before. */
async function newPairs(s: Schedule): Promise<{ line: string; state: Record<string, unknown> } | null> {
  const pairs = await pairsNow(s.brandId).catch(() => []);
  const told = (Array.isArray(s.state.pairs) ? s.state.pairs : []).map(String);
  const fresh = pairs.filter((p) => !told.includes(p.id));
  if (!fresh.length) return null;
  return {
    line: `${fresh.length} new video${fresh.length === 1 ? '' : 's'} ready to clone on Trends, for ${fresh.map((p) => p.title.slice(0, 60)).join('; ')}.`,
    state: { ...s.state, pairs: [...fresh.map((p) => p.id), ...told].slice(0, 200) },
  };
}

async function runScan(s: Schedule): Promise<Outcome> {
  const out = await scanAll(s);
  // Told only after a good search: a problem has its own notice.
  const ready = out.searched ? await newPairs(s) : null;
  if (!ready) return out;
  const good = out.notice === 'schedule-done';
  return { ...out, message: (good ? `${ready.line}\n${out.message}` : `${out.message}\n${ready.line}`).slice(0, 2000), state: ready.state, ...(good ? { notice: 'schedule-pick' as const, page: '/channels?tab=trends' } : {}) };
}

async function scanAll(s: Schedule): Promise<Outcome & { searched?: boolean }> {
  const c = s.config as unknown as ScanConfig;
  const picked = await scanTargets(s.brandId, c);
  // Keywords (Trends) searched too when ticked.
  const kw = c.terms ? await scanAllTerms(s.brandId) : null;
  if (kw?.scanned) {
    await lookAtNew(s.brandId);
    await watchPairs(s.brandId);
  }
  const kwLine = kw ? `Searched ${kw.scanned} keyword${kw.scanned === 1 ? '' : 's'}${kw.failed.length ? `, ${kw.failed.length} failed` : ''}.` : null;
  if (!picked.length) {
    if (kw?.scanned) return { status: kw.failed.length < kw.scanned ? 'ok' : 'failed', message: [kwLine!, ...kw.failed.slice(0, 5)].join('\n').slice(0, 2000), notice: kw.failed.length ? 'schedule-problem' : 'schedule-done', searched: true };
    return { status: 'skipped', message: 'No channel matches this schedule.', notice: 'schedule-problem' };
  }
  const failed: string[] = [];
  for (const ch of picked) {
    const r = await scanChannelNow(ch.id);
    if (!r.ok) failed.push(`${ch.handle}: ${r.error ?? 'failed'}`);
  }
  const ok = picked.length - failed.length;
  const head = `Scanned ${picked.length} channel${picked.length === 1 ? '' : 's'}: ${ok} read${failed.length ? `, ${failed.length} failed` : ''}.`;
  const lines = [head, ...failed.slice(0, 5), ...(kwLine ? [kwLine, ...kw!.failed.slice(0, 5)] : [])];
  return { status: ok ? 'ok' : 'failed', message: lines.join('\n').slice(0, 2000), notice: ok && !kw?.failed.length ? 'schedule-done' : 'schedule-problem', searched: Boolean(kw?.scanned) };
}

async function runBatch(s: Schedule): Promise<Outcome> {
  const c = s.config as unknown as BatchConfig;
  const [t] = await db.select({ id: socialTemplates.id, name: socialTemplates.name }).from(socialTemplates).where(and(eq(socialTemplates.id, c.templateId), eq(socialTemplates.brandId, s.brandId)));
  if (!t) return { status: 'failed', message: 'Its template was deleted: pick another one.', notice: 'schedule-problem' };
  const want = Math.min(c.perRun, c.products.length);
  const allow = await allowanceNow(s, want, c);
  if (!allow.n) return { status: 'skipped', message: `Held back: ${allow.why}`, notice: 'schedule-problem' };
  const turn = inTurn(await resolveProducts(s.brandId, c.products), Number(s.state.next ?? 0), allow.n);
  const est = await estimateBatch(t.id, turn.picked.length);
  const { batchId } = await startBatch({
    brandId: s.brandId,
    templateId: t.id,
    name: `${s.name} · ${day()}`.slice(0, 140),
    items: turn.picked.map((p) => ({ productName: p.productName, link: isImageLink(p.link) ? null : p.link, photos: isImageLink(p.link) ? [{ url: p.link }] : [], facts: p.facts || null, channelIds: c.channelIds })),
    options: { adKind: c.adKind },
    estimateTotal: est.total,
    createdBy: s.createdBy,
  });
  const fewer = allow.why ? ` Only ${allow.n} of ${want}: ${allow.why}.` : '';
  return {
    status: 'ok',
    message: `Started ${turn.picked.length} video${turn.picked.length === 1 ? '' : 's'} from “${t.name}”: ${turn.picked.map((p) => p.productName || p.link).join(', ')}. Each stops at its frame review, unless Autopilot (Settings › QC & auto-fix) approves its frames once they all pass QC.${fewer}`,
    batchId,
    state: { ...s.state, next: turn.next },
    notice: allow.why ? 'schedule-problem' : 'schedule-done',
  };
}

/**
 * Outliers worth cloning now: competitors' (×their channel's median) and the
 * Trends keywords' results (×their search's median), best score first, none
 * cloned or offered before.
 */
export async function pickOutliers(s: Schedule, c: CloneConfig, now = new Date()) {
  const since = new Date(now.getTime() - c.withinDays * 86_400_000);
  const fromChannels = c.fromChannels !== false;
  const rows = !fromChannels ? [] : await db
    .select({
      id: channelVideos.id,
      channelVideoId: sql<string | null>`${channelVideos.id}`,
      url: channelVideos.url,
      title: channelVideos.title,
      score: channelVideos.score,
      views: channelVideos.views,
      thumbnailUrl: channelVideos.thumbnailUrl,
      publishedAt: channelVideos.publishedAt,
      handle: channels.handle,
      platform: channels.platform,
    })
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
  if (c.fromTerms) {
    const found = await db
      .select({
        id: trendVideos.id,
        url: trendVideos.url,
        title: trendVideos.title,
        score: trendVideos.score,
        views: trendVideos.views,
        thumbnailUrl: trendVideos.thumbnailUrl,
        publishedAt: trendVideos.publishedAt,
        handle: trendVideos.handle,
        platform: trendVideos.platform,
      })
      .from(trendVideos)
      .innerJoin(trendTerms, eq(trendTerms.id, trendVideos.termId))
      .where(
        and(
          eq(trendVideos.brandId, s.brandId),
          c.termIds?.length ? inArray(trendVideos.termId, c.termIds) : sql`true`,
          isNotNull(trendVideos.score),
          gte(trendVideos.score, c.minScore),
          gte(sql`coalesce(${trendVideos.publishedAt}, ${trendVideos.firstSeenAt})`, since),
        ),
      )
      .orderBy(desc(trendVideos.score))
      .limit(200);
    const have = new Set(rows.map((r) => r.url));
    for (const f of found) if (!have.has(f.url)) rows.push({ ...f, channelVideoId: null });
    rows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  }
  const done = new Set((Array.isArray(s.state.cloned) ? s.state.cloned : []).map(String));
  const urls = rows.map((r) => r.url);
  if (urls.length) {
    const made = await db.select({ u: socialProjects.sourceUrl }).from(socialProjects).where(and(eq(socialProjects.brandId, s.brandId), inArray(socialProjects.sourceUrl, urls)));
    for (const m of made) if (m.u) done.add(m.u);
    const offered = await db.select({ u: scheduleProposals.url }).from(scheduleProposals).where(and(eq(scheduleProposals.scheduleId, s.id), inArray(scheduleProposals.url, urls)));
    for (const o of offered) done.add(o.u);
  }
  return rows.filter((r) => !done.has(r.url));
}

/** Clone these outliers, one product each (an import batch); returns the batch. */
export async function cloneOutliers(
  s: Schedule,
  c: CloneConfig,
  list: { url: string; handle: string; score: number | null }[],
  products: ProductRef[],
  createdBy: string | null,
): Promise<string> {
  const { batchId } = await startImport({
    brandId: s.brandId,
    name: `${s.name} · ${day()}`.slice(0, 140),
    rows: list.map((v, i) => ({
      videoLink: v.url,
      productName: products[i].productName,
      // A product given as a photo link (.jpg…) is its photo, not a page to read.
      productLink: isImageLink(products[i].link) ? '' : products[i].link,
      photoLinks: isImageLink(products[i].link) ? [products[i].link] : [],
      adKind: c.adKind,
      name: `${products[i].productName || 'Clone'} · ${v.handle} ×${x10(v.score)}`.slice(0, 140),
      brief: '',
      facts: products[i].facts ?? '',
      imageModel: null,
      videoModel: null,
      // Not approved by the schedule: each run stops at its frame review, unless the app's Autopilot
      // (Settings › QC & auto-fix) approves frames that all pass QC (owner's call, 2026-12-18).
      autoApprove: false,
      channelIds: c.channelIds,
    })),
    options: { autoApprove: 'no' },
    createdBy,
  });
  return batchId;
}

async function runClone(s: Schedule): Promise<Outcome> {
  const c = s.config as unknown as CloneConfig;
  if (c.scanFirst) {
    if (c.fromChannels !== false) {
      const all = await listChannels(s.brandId, 'competitor');
      for (const ch of all.filter((x) => !c.sourceIds.length || c.sourceIds.includes(x.id))) await scanChannelNow(ch.id);
    }
    if (c.fromTerms) await scanAllTerms(s.brandId, c.termIds);
  }
  const found = await pickOutliers(s, c);
  const nothing = `No new outlier of ×${c.minScore} or more posted in the last ${c.withinDays} day${c.withinDays === 1 ? '' : 's'}.`;
  if (!found.length) return { status: 'skipped', message: nothing, notice: null };

  // Offered for a pick: nothing is made or paid for until a person clones one.
  if (c.pick) {
    const offer = found.slice(0, c.perRun);
    await db
      .insert(scheduleProposals)
      .values(
        offer.map((v) => ({
          scheduleId: s.id,
          brandId: s.brandId,
          channelVideoId: v.channelVideoId,
          url: v.url,
          title: v.title,
          handle: v.handle,
          platform: v.platform,
          score: v.score,
          views: v.views,
          thumbnailUrl: v.thumbnailUrl,
          publishedAt: v.publishedAt,
        })),
      )
      .onConflictDoNothing();
    return {
      status: 'ok',
      message: `Found ${offer.length} outlier${offer.length === 1 ? '' : 's'} to pick: ${offer.map((v) => `${v.handle} ×${x10(v.score)}`).join(', ')}. Choose a product for each on Schedules and clone, or dismiss.`,
      notice: 'schedule-pick',
    };
  }

  const allow = await allowanceNow(s, Math.min(c.perRun, found.length), c);
  if (!allow.n) return { status: 'skipped', message: `Held back: ${allow.why}`, notice: 'schedule-problem' };
  const fresh = found.slice(0, allow.n);
  const list = await resolveProducts(s.brandId, c.products);
  const turn = assignProducts(fresh.map((v) => v.title), list, Number(s.state.next ?? 0), c.match !== 'turn');
  const batchId = await cloneOutliers(s, c, fresh, turn.picks.map((p) => list[p.index]), s.createdBy);
  const cloned = [...fresh.map((v) => v.url), ...(Array.isArray(s.state.cloned) ? s.state.cloned.map(String) : [])].slice(0, 500);
  return {
    status: 'ok',
    message: `Cloning ${fresh.length} outlier${fresh.length === 1 ? '' : 's'}: ${fresh.map((v) => `${v.handle} ×${x10(v.score)}`).join(', ')}. Each stops at its frame review, unless Autopilot (Settings › QC & auto-fix) approves its frames once they all pass QC.${allow.why ? ` Only ${allow.n}: ${allow.why}.` : ''}`,
    batchId,
    state: { ...s.state, next: turn.next, cloned },
    notice: allow.why ? 'schedule-problem' : 'schedule-done',
  };
}

/** Tell the notice channels how a run went (Settings › Notifications › Schedules). Never throws. */
export async function noticeRun(runId: string, name: string, kind: AccountEventKind, message: string, page = '/schedules'): Promise<void> {
  const link = `${process.env.APP_URL?.replace(/\/$/, '') ?? ''}${page}`;
  await notifyEvent({ at: Date.now(), account: `schedule:${runId}`, kind, text: `Schedule “${name}”: ${message.split('\n')[0].slice(0, 400)} ${link}` });
}

/** Run a schedule now; returns its run's id, or null when it is already running. */
export async function runSchedule(id: string, trigger: 'clock' | 'now' | 'missed', opts: { skip?: string } = {}): Promise<string | null> {
  if (busy.has(id)) return null;
  const [s] = await db.select().from(schedules).where(eq(schedules.id, id));
  if (!s) return null;
  busy.add(id);
  const [r] = await db
    .insert(scheduleRuns)
    .values({ scheduleId: id, trigger, status: opts.skip ? 'skipped' : 'running', message: opts.skip ?? null, finishedAt: opts.skip ? new Date() : null })
    .returning({ id: scheduleRuns.id });
  if (opts.skip) {
    busy.delete(id);
    await noticeRun(r.id, s.name, 'schedule-problem', opts.skip);
    return r.id;
  }
  void (async () => {
    let out: Outcome;
    try {
      out = s.kind === 'scan' ? await runScan(s) : s.kind === 'batch' ? await runBatch(s) : await runClone(s);
    } catch (err) {
      out = { status: 'failed', message: err instanceof Error ? err.message : String(err), notice: 'schedule-problem' };
    }
    try {
      await db.update(scheduleRuns).set({ status: out.status, message: out.message, batchId: out.batchId ?? null, finishedAt: new Date() }).where(eq(scheduleRuns.id, r.id));
      if (out.state) await db.update(schedules).set({ state: out.state, updatedAt: new Date() }).where(eq(schedules.id, id));
    } catch {
      /* the database went away: the run stays "running" until the next start tidies it */
    } finally {
      busy.delete(id);
    }
    if (out.notice) await noticeRun(r.id, s.name, out.notice, out.message, out.page);
  })();
  return r.id;
}
