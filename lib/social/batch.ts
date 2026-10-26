import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db';
import { runs, socialProjects, socialTemplates, videoBatches, type BatchItem } from '../db/schema';
import { estimateTemplate } from './build';
import { startFromTemplate } from './template';
import { isWorking, track } from './background';
import { emitBatchDone } from '../webhooks/events';

/**
 * One template, many products (/create/batch). Each product becomes its own
 * project and run, made ONE AFTER ANOTHER (each adaptation is a Claude call;
 * the runs then queue for the worker, whose account pacing and health limit how
 * fast frames are drawn). Every run stops at its frame review like any other
 * video: nothing beyond the frames is paid for until the user approves that
 * run's frames. No run is approved on the user's behalf.
 *
 * A product given as a link has its title and photos read from the page
 * (lib/static/sources.ts fetchProduct — Etsy, Shopify, plain pages).
 */

export const MAX_BATCH = 20;

/** What the batch will cost: the template's estimate for each product. */
export async function estimateBatch(templateId: string, products: number): Promise<{ perVideo: number; total: number; lines: { label: string; detail: string; credits: number }[] }> {
  const [t] = await db.select({ shots: socialTemplates.shots }).from(socialTemplates).where(eq(socialTemplates.id, templateId));
  if (!t) throw new Error('Template not found');
  const one = estimateTemplate(t);
  return {
    perVideo: one.total,
    total: +(one.total * products).toFixed(3),
    lines: one.lines.map((l) => ({ label: l.label, detail: `${l.detail} × ${products}`, credits: +(l.credits * products).toFixed(3) })),
  };
}

export async function startBatch(args: {
  brandId: string;
  templateId: string;
  name: string;
  items: { productName: string; link?: string | null; photos?: { url: string }[]; facts?: string | null }[];
  options: Record<string, string | null>;
  estimateTotal: number;
  createdBy: string | null;
}): Promise<{ batchId: string }> {
  const items: BatchItem[] = args.items.slice(0, MAX_BATCH).map((i) => ({
    productName: i.productName.trim(),
    link: i.link?.trim() || null,
    photos: i.photos ?? [],
    facts: i.facts?.trim() || null,
    projectId: null,
    status: 'queued',
    error: null,
  }));
  if (!items.length) throw new Error('Add at least one product.');
  for (const [n, i] of items.entries()) {
    if (!i.productName && !i.link) throw new Error(`Product ${n + 1}: give a name or a link.`);
    if (!i.photos.length && !i.link) throw new Error(`Product ${n + 1} (${i.productName}): add photos or a product link.`);
  }
  const [batch] = await db
    .insert(videoBatches)
    .values({ brandId: args.brandId, templateId: args.templateId, name: args.name, items, options: args.options, estimateTotal: args.estimateTotal, createdBy: args.createdBy })
    .returning({ id: videoBatches.id });
  run(batch.id);
  return { batchId: batch.id };
}

/** Carry on a batch whose processing stopped (the app restarted): products not started yet, and ones still being prepared. */
export function resumeBatch(batchId: string): boolean {
  if (isWorking(`batch:${batchId}`)) return false;
  run(batchId);
  return true;
}

export function batchRunning(batchId: string): boolean {
  return isWorking(`batch:${batchId}`);
}

function run(batchId: string) {
  track(`batch:${batchId}`, () => processBatch(batchId));
}

async function setItem(batchId: string, index: number, change: Partial<BatchItem>): Promise<BatchItem[]> {
  const [b] = await db.select({ items: videoBatches.items }).from(videoBatches).where(eq(videoBatches.id, batchId));
  const items = [...(b?.items ?? [])];
  items[index] = { ...items[index], ...change };
  await db.update(videoBatches).set({ items, updatedAt: new Date() }).where(eq(videoBatches.id, batchId));
  return items;
}

const POLL_MS = 3000;
const ADAPT_TIMEOUT_MS = 20 * 60_000;

/** Wait for a project to leave "adapting": its run created, or failed. */
async function waitForProject(projectId: string): Promise<{ ok: boolean; runId: string | null; error: string | null }> {
  const until = Date.now() + ADAPT_TIMEOUT_MS;
  for (;;) {
    const [p] = await db.select({ status: socialProjects.status, runId: socialProjects.runId, error: socialProjects.error }).from(socialProjects).where(eq(socialProjects.id, projectId));
    if (!p) return { ok: false, runId: null, error: 'The project was deleted.' };
    if (p.runId) return { ok: true, runId: p.runId, error: null };
    if (p.status === 'failed') return { ok: false, runId: null, error: p.error ?? 'Failed.' };
    if (Date.now() > until) return { ok: false, runId: null, error: 'Still preparing after 20 minutes — open it to retry.' };
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

export async function processBatch(batchId: string): Promise<void> {
  const [batch] = await db.select().from(videoBatches).where(eq(videoBatches.id, batchId));
  if (!batch || batch.status !== 'running') return;
  for (let i = 0; i < batch.items.length; i++) {
    // Read again each time: a stop between two products is honoured.
    const [now] = await db.select({ status: videoBatches.status, items: videoBatches.items }).from(videoBatches).where(eq(videoBatches.id, batchId));
    if (!now || now.status !== 'running') return;
    const item = now.items[i];
    if (item.status === 'created' || item.status === 'failed') continue;
    try {
      let projectId = item.projectId ?? null;
      if (!projectId) {
        let photos = item.photos;
        let productName = item.productName;
        let facts = item.facts ?? null;
        if (!photos.length && item.link) {
          const { fetchProduct } = await import('../static/sources');
          const p = await fetchProduct(item.link);
          photos = p.photos.slice(0, 10).map((url) => ({ url }));
          productName = productName || p.title;
          facts = [facts, p.facts].filter(Boolean).join('\n').slice(0, 4000) || null;
        }
        await setItem(batchId, i, { status: 'preparing', photos, productName, facts });
        const o = batch.options;
        const started = await startFromTemplate({
          templateId: batch.templateId,
          brandId: batch.brandId,
          name: `${productName} · ${batch.name}`.slice(0, 140),
          productName,
          brief: o.notes ?? null,
          attributes: o.lettering ?? null,
          photos,
          imageProvider: o.imageProvider ?? null,
          videoProvider: o.videoProvider ?? null,
          adKind: (['social', 'ugc', 'vsl'] as const).find((k) => k === o.adKind),
          voiceId: o.voiceId ?? null,
          textMode: (['onscreen', 'captions', 'none'] as const).find((k) => k === o.textMode),
          talent: o.talent ?? null,
          productFacts: facts,
        });
        projectId = started.projectId;
        await db.update(socialProjects).set({ batchId, createdBy: batch.createdBy }).where(eq(socialProjects.id, projectId));
        await setItem(batchId, i, { projectId });
      }
      const done = await waitForProject(projectId);
      if (done.runId) await db.update(runs).set({ batchId, ...(batch.createdBy ? { createdBy: batch.createdBy } : {}) }).where(eq(runs.id, done.runId));
      await setItem(batchId, i, done.ok ? { status: 'created', error: null } : { status: 'failed', error: done.error });
    } catch (err) {
      await setItem(batchId, i, { status: 'failed', error: err instanceof Error ? err.message : String(err) });
    }
  }
  const [done] = await db
    .update(videoBatches)
    .set({ status: 'done', updatedAt: new Date() })
    .where(and(eq(videoBatches.id, batchId), eq(videoBatches.status, 'running')))
    .returning({ id: videoBatches.id, name: videoBatches.name, brandId: videoBatches.brandId, items: videoBatches.items });
  // Only the call that moved it to done tells the webhooks (a resumed batch does not tell twice).
  if (done) void emitBatchDone(done);
}

/** A batch with each product's run: status, frames waiting for review, export. */
export async function batchView(batchId: string) {
  const [batch] = await db.select().from(videoBatches).where(eq(videoBatches.id, batchId));
  if (!batch) return null;
  const projectIds = batch.items.map((i) => i.projectId).filter((x): x is string => Boolean(x));
  const projectsRows = projectIds.length
    ? await db.select({ id: socialProjects.id, runId: socialProjects.runId, status: socialProjects.status }).from(socialProjects).where(inArray(socialProjects.id, projectIds))
    : [];
  const runIds = projectsRows.map((p) => p.runId).filter((x): x is string => Boolean(x));
  const runRows = runIds.length
    ? await db.select({ id: runs.id, name: runs.name, status: runs.status, error: runs.error, estimate: runs.estimate, actualUsd: runs.actualUsd }).from(runs).where(inArray(runs.id, runIds))
    : [];
  const [template] = await db.select({ name: socialTemplates.name }).from(socialTemplates).where(eq(socialTemplates.id, batch.templateId));
  return {
    ...batch,
    templateName: template?.name ?? null,
    running: batchRunning(batchId),
    items: batch.items.map((i) => {
      const p = projectsRows.find((x) => x.id === i.projectId);
      const r = p?.runId ? runRows.find((x) => x.id === p.runId) : undefined;
      return { ...i, run: r ?? null, projectStatus: p?.status ?? null };
    }),
  };
}

export async function stopBatch(batchId: string): Promise<void> {
  await db.update(videoBatches).set({ status: 'stopped', updatedAt: new Date() }).where(eq(videoBatches.id, batchId));
}
