import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db';
import { scheduleProposals, scheduleRuns, schedules } from '../db/schema';
import { ScheduleError } from './errors';
import { cloneOutliers } from './run';
import { inTurn, type CloneConfig } from './types';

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
  // Each open outlier of a schedule suggests the next product after the one before it, oldest first.
  const seen = new Map<string, number>();
  const order = [...rows].sort((a, b) => a.p.createdAt.getTime() - b.p.createdAt.getTime() || (b.p.score ?? 0) - (a.p.score ?? 0));
  const nth = new Map(order.map((r) => {
    const k = seen.get(r.p.scheduleId) ?? 0;
    seen.set(r.p.scheduleId, k + 1);
    return [r.p.id, k];
  }));
  return rows.map(({ p, scheduleName, config, state }) => {
    const products = ((config as unknown as CloneConfig).products ?? []).map((x) => ({ productName: x.productName, link: x.link }));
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
      /** The product next in turn: the one picked unless the person picks another. */
      suggested: products.length ? (Number(state.next ?? 0) + (nth.get(p.id) ?? 0)) % products.length : 0,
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
    const product = c.products[i];
    const batchId = await cloneOutliers(s, c, [{ url: p.url, handle: p.handle, score: p.score }], [product], userId ?? s.createdBy);
    await db.update(scheduleProposals).set({ batchId }).where(eq(scheduleProposals.id, id));
    await db.insert(scheduleRuns).values({
      scheduleId: s.id,
      trigger: 'picked',
      status: 'ok',
      message: `Cloning ${p.handle} ×${Math.round((p.score ?? 0) * 10) / 10} for ${product.productName || product.link}. It stops at its frame review.`,
      batchId,
      finishedAt: new Date(),
    });
    // The product used moves the turn on, when it was the one next in turn.
    const next = inTurn(c.products, Number(s.state.next ?? 0), 1);
    if (c.products.indexOf(next.picked[0]) === i) await db.update(schedules).set({ state: { ...s.state, next: next.next } }).where(eq(schedules.id, s.id));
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
