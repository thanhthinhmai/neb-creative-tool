import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db';
import { scheduleProposals, scheduleRuns, schedules } from '../db/schema';
import { ScheduleError } from './errors';
import { cloneOutliers } from './run';
import { type CloneConfig } from './types';
import { resolveProducts, type ProductRef } from '../products/store';
import { assignProducts } from '../products/match';

/**
 * Outliers a clone schedule offered for a pick (/schedules): a person picks the
 * product and clones it, or dismisses it. A clone is an import batch like the
 * schedule's own, recorded as a "picked" run of the schedule, so it counts in its
 * history and its limits; a person's pick is never held back by them.
 */

export async function openProposals(brandId: string) {
  const rows = await db
    .select({ p: scheduleProposals, scheduleName: schedules.name, config: schedules.config, state: schedules.state })
    .from(scheduleProposals)
    .innerJoin(schedules, eq(schedules.id, scheduleProposals.scheduleId))
    .where(and(eq(scheduleProposals.brandId, brandId), eq(scheduleProposals.status, 'open')))
    .orderBy(desc(scheduleProposals.createdAt), desc(scheduleProposals.score))
    .limit(100);
  // Each schedule's open outliers, oldest first, take products as its runs would:
  // a product whose tags are in the title, else the next in turn after the one before.
  const bySchedule = new Map<string, typeof rows>();
  for (const r of rows) bySchedule.set(r.p.scheduleId, [...(bySchedule.get(r.p.scheduleId) ?? []), r]);
  const suggest = new Map<string, { index: number; tags: string[] }>();
  const lists = new Map<string, ProductRef[]>();
  for (const [scheduleId, group] of bySchedule) {
    const c = group[0].config as unknown as CloneConfig;
    const list = await resolveProducts(brandId, c.products ?? []);
    lists.set(scheduleId, list);
    const order = [...group].sort((a, b) => a.p.createdAt.getTime() - b.p.createdAt.getTime() || (b.p.score ?? 0) - (a.p.score ?? 0));
    const { picks } = assignProducts(order.map((r) => r.p.title), list, Number(group[0].state.next ?? 0), c.match !== 'turn');
    order.forEach((r, i) => suggest.set(r.p.id, picks[i]));
  }
  return rows.map(({ p, scheduleName }) => {
    const products = (lists.get(p.scheduleId) ?? []).map((x) => ({ productName: x.productName, link: x.link, tags: x.tags ?? [] }));
    const m = suggest.get(p.id) ?? { index: 0, tags: [] };
    return {
      id: p.id,
      scheduleId: p.scheduleId,
      scheduleName,
      url: p.url,
      title: p.title,
      handle: p.handle,
      platform: p.platform,
      score: p.score,
      views: p.views,
      thumbnailUrl: p.thumbnailUrl,
      publishedAt: p.publishedAt?.toISOString() ?? null,
      createdAt: p.createdAt.toISOString(),
      products,
      /** The product suggested: by its tags found in the title, else the one next in turn. */
      suggested: products.length ? m.index : 0,
      /** The tags that picked it (none: in turn). */
      matched: m.tags,
    };
  });
}

async function load(brandId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ScheduleError(404, 'That outlier is gone — reload the page.');
  const [row] = await db
    .select({ p: scheduleProposals, s: schedules })
    .from(scheduleProposals)
    .innerJoin(schedules, eq(schedules.id, scheduleProposals.scheduleId))
    .where(and(eq(scheduleProposals.id, id), eq(scheduleProposals.brandId, brandId)));
  if (!row) throw new ScheduleError(404, 'That outlier is gone — reload the page.');
  if (row.p.status !== 'open') throw new ScheduleError(409, row.p.status === 'cloned' ? 'It is being cloned already.' : 'It was dismissed.');
  return row;
}

/** Clone one offered outlier for the product at `productIndex` of its schedule's list. */
export async function cloneProposal(brandId: string, id: string, productIndex: unknown, userId: string | null): Promise<{ batchId: string }> {
  const { p, s } = await load(brandId, id);
  const c = s.config as unknown as CloneConfig;
  const list = await resolveProducts(brandId, c.products);
  const i = Number(productIndex);
  if (!Number.isInteger(i) || i < 0 || i >= c.products.length) throw new ScheduleError(400, 'Pick one of the schedule’s products.');
  // Claimed first, so two clicks never make two clones.
  const [claimed] = await db
    .update(scheduleProposals)
    .set({ status: 'cloned', decidedBy: userId, decidedAt: new Date() })
    .where(and(eq(scheduleProposals.id, id), eq(scheduleProposals.status, 'open')))
    .returning({ id: scheduleProposals.id });
  if (!claimed) throw new ScheduleError(409, 'It is being cloned already.');
  try {
    const product = list[i];
    const batchId = await cloneOutliers(s, c, [{ url: p.url, handle: p.handle, score: p.score }], [product], userId ?? s.createdBy);
    await db.update(scheduleProposals).set({ batchId }).where(eq(scheduleProposals.id, id));
    await db.insert(scheduleRuns).values({
      scheduleId: s.id,
      trigger: 'picked',
      status: 'ok',
      message: `Cloning ${p.handle} ×${Math.round((p.score ?? 0) * 10) / 10} for ${product.productName || product.link}. It stops at its frame review, unless Autopilot (Settings › QC & auto-fix) approves its frames once they all pass QC.`,
      batchId,
      finishedAt: new Date(),
    });
    // The product used moves the turn on, when it was the one next in turn.
    const cur = ((Number(s.state.next ?? 0) % list.length) + list.length) % list.length;
    if (cur === i) await db.update(schedules).set({ state: { ...s.state, next: (cur + 1) % list.length } }).where(eq(schedules.id, s.id));
    return { batchId };
  } catch (err) {
    await db.update(scheduleProposals).set({ status: 'open', decidedBy: null, decidedAt: null }).where(eq(scheduleProposals.id, id));
    throw err;
  }
}

export async function dismissProposal(brandId: string, id: string, userId: string | null): Promise<void> {
  await load(brandId, id);
  await db.update(scheduleProposals).set({ status: 'dismissed', decidedBy: userId, decidedAt: new Date() }).where(and(eq(scheduleProposals.id, id), eq(scheduleProposals.status, 'open')));
}
