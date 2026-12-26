import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db';
import { runs, socialProjects, socialTemplates, videoBatches, type BatchItem } from '../db/schema';
import { estimateTemplate } from './build';
import { startFromTemplate } from './template';
import { isWorking, track } from './background';
import { emitBatchDone } from '../webhooks/events';
import { tagVideo } from '../channels/targets';
import { visibleProjectIds } from '../channels/access';
import { seesAll, type Viewer } from '../channels/rules';
import { libraryMatch, withOwn } from '../products/store';

/**
 * One template, many products (/create/batch). Each product becomes its own
 * project and run, made ONE AFTER ANOTHER (each adaptation is a Claude call;
 * the runs then queue for the worker, whose account pacing and health limit how
 * fast frames are drawn). Every run stops at its frame review like any other
 * video: nothing beyond the frames is paid for until the user approves that
 * run's frames. No run is approved on the user's behalf.
 *
 * A product given as a link has its title and photos read from the page
 * (lib/static/sources.ts fetchProduct — Etsy, Shopify, plain pages). A product of
 * the library brings the photos added to it as well.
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
  items: { productName: string; link?: string | null; photos?: { url: string }[]; facts?: string | null; channelIds?: string[] }[];
  options: Record<string, string | null>;
  estimateTotal: number;
  createdBy: string | null;
}): Promise<{ batchId: string }> {
  const items: BatchItem[] = args.items.slice(0, MAX_BATCH).map((i) => ({
    productName: i.productName.trim(),
    link: i.link?.trim() || null,
    photos: i.photos ?? [],
    facts: i.facts?.trim() || null,
    channelIds: i.channelIds ?? [],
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
  let readFails = 0;
  for (;;) {
    // One failed read is not a failed row (see the analysis wait below).
    const read = await db.select({ status: socialProjects.status, runId: socialProjects.runId, error: socialProjects.error }).from(socialProjects).where(eq(socialProjects.id, projectId)).then(
      (rows) => ((readFails = 0), { rows }),
      (err: unknown) => {
        if (++readFails >= 5) throw err;
        return null;
      },
    );
    if (!read) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      continue;
    }
    const [p] = read.rows;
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
    if (batch.kind === 'import' || item.videoLink) {
      await importItem(batch, i, item);
      continue;
    }
    if (!batch.templateId) {
      await setItem(batchId, i, { status: 'failed', error: 'No template for this product.' });
      continue;
    }
    const templateId = batch.templateId;
    try {
      let projectId = item.projectId ?? null;
      if (!projectId) {
        let photos = item.photos;
        let productName = item.productName;
        let facts = item.facts ?? null;
        const { id: productId, photos: own } = await libraryMatch(batch.brandId, [item.link, ...photos.map((p) => p.url)]);
        if (!photos.length && item.link) {
          const p = await readPage(item.link, Boolean(own.length && productName));
          photos = p.photos.map((url) => ({ url }));
          productName = productName || p.title;
          facts = [facts, p.facts].filter(Boolean).join('\n').slice(0, 4000) || null;
        }
        if (own.length) photos = withOwn(photos.map((p) => p.url), own).map((url) => ({ url }));
        await setItem(batchId, i, { status: 'preparing', photos, productName, facts });
        const o = batch.options;
        const started = await startFromTemplate({
          templateId,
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
          productId,
        });
        projectId = started.projectId;
        await db.update(socialProjects).set({ batchId, createdBy: batch.createdBy }).where(eq(socialProjects.id, projectId));
        // The channels this product's video is meant for: tags on the project, carried to its run.
        if (item.channelIds?.length) await tagVideo(batch.brandId, { projectId }, item.channelIds, batch.createdBy);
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

/**
 * A batch with each product's run: status, frames waiting for review, export.
 * For a member who did not start it, only the products whose video they may
 * see (the rest are counted in hiddenItems, so no link leads to a not-found),
 * and Stop / Resume are left to the one who started it and the owner (mayControl).
 * No viewer given = everything (the owner's view).
 */
export async function batchView(batchId: string, viewer: Viewer = null) {
  const [row] = await db.select().from(videoBatches).where(eq(videoBatches.id, batchId));
  if (!row) return null;
  const mine = seesAll(viewer) || (row.createdBy != null && row.createdBy === viewer!.id);
  let batch = row;
  let hiddenItems = 0;
  if (!mine) {
    const seen = new Set(await visibleProjectIds(viewer, row.items.map((i) => i.projectId).filter((x): x is string => Boolean(x))));
    const items = row.items.filter((i) => i.projectId && seen.has(i.projectId));
    hiddenItems = row.items.length - items.length;
    batch = { ...row, items };
  }
  const projectIds = batch.items.map((i) => i.projectId).filter((x): x is string => Boolean(x));
  const projectsRows = projectIds.length
    ? await db.select({ id: socialProjects.id, runId: socialProjects.runId, status: socialProjects.status }).from(socialProjects).where(inArray(socialProjects.id, projectIds))
    : [];
  const runIds = projectsRows.map((p) => p.runId).filter((x): x is string => Boolean(x));
  const runRows = runIds.length
    ? await db.select({ id: runs.id, name: runs.name, status: runs.status, error: runs.error, estimate: runs.estimate, actualUsd: runs.actualUsd }).from(runs).where(inArray(runs.id, runIds))
    : [];
  const [template] = batch.templateId ? await db.select({ name: socialTemplates.name }).from(socialTemplates).where(eq(socialTemplates.id, batch.templateId)) : [];
  return {
    ...batch,
    templateName: template?.name ?? null,
    running: batchRunning(batchId),
    hiddenItems,
    mayControl: mine,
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

// ---------------------------------------------------------------- import

/**
 * An import (/create/import): a file of rows, each a reference video and a product. Each row
 * is cloned in turn — the video downloaded and analysed, the shots planned and the lines
 * written (lib/social/project.ts analyzeProject), the run created with the batch's models —
 * and the NEXT row starts only when this one's run has drawn its frames and stopped at the
 * frame review (or failed): one video at a time through the worker (the owner's call,
 * 2026-11-21). As everywhere, no clip is made before someone approves that run's frames
 * (autopilot, when it is on, approves on its own as it does for any run).
 */
export async function startImport(args: {
  brandId: string;
  name: string;
  rows: {
    videoLink: string;
    productName: string;
    productLink: string;
    photoLinks: string[];
    adKind: 'social' | 'ugc' | 'vsl' | null;
    name: string;
    brief: string;
    facts: string;
    imageModel: string | null;
    videoModel: string | null;
    autoApprove: boolean | null;
    channelIds?: string[];
  }[];
  options: Record<string, string | null>;
  createdBy: string | null;
}): Promise<{ batchId: string }> {
  const items: BatchItem[] = args.rows.slice(0, MAX_IMPORT).map((r) => ({
    productName: r.productName.trim(),
    link: r.productLink.trim() || null,
    photos: [],
    photoLinks: r.photoLinks,
    facts: r.facts.trim() || null,
    videoLink: r.videoLink.trim(),
    adKind: r.adKind,
    name: r.name.trim() || null,
    brief: r.brief.trim() || null,
    imageModel: r.imageModel,
    videoModel: r.videoModel,
    autoApprove: r.autoApprove,
    channelIds: r.channelIds ?? [],
    projectId: null,
    status: 'queued',
    error: null,
  }));
  if (!items.length) throw new Error('The file has no videos to make.');
  const [batch] = await db
    .insert(videoBatches)
    .values({ brandId: args.brandId, kind: 'import', templateId: null, name: args.name, items, options: args.options, createdBy: args.createdBy })
    .returning({ id: videoBatches.id });
  run(batch.id);
  return { batchId: batch.id };
}

export { MAX_IMPORT } from './importFile';
import { MAX_IMPORT } from './importFile';

/** How long a row may take to be analysed and planned, then to draw its frames, before the next one starts anyway. */
const PLAN_TIMEOUT_MS = 30 * 60_000;
const FRAMES_TIMEOUT_MS = 90 * 60_000;
/** Run states before the frame review: the next row waits while its run is in one of these. */
const BEFORE_REVIEW = new Set(['draft', 'queued', 'running', 'approved_plan']);

/** A product's page. `enough`: its name and photos are known without it, so a page that cannot be read stops nothing. */
async function readPage(link: string, enough: boolean): Promise<{ title: string; facts: string; photos: string[] }> {
  const { fetchProduct } = await import('../static/sources');
  try {
    const p = await fetchProduct(link);
    return { title: p.title, facts: p.facts, photos: p.photos.slice(0, 10) };
  } catch (err) {
    if (!enough) throw err;
    return { title: '', facts: '', photos: [] };
  }
}

/** A row's product: its page gives a title, photos and facts when no photo links are given; `own` = its photos in the library. */
export async function importProduct(item: Pick<BatchItem, 'productName' | 'link' | 'facts' | 'photoLinks'>, own: string[] = []): Promise<{ productName: string; facts: string | null; photos: { url: string }[] }> {
  let productName = item.productName;
  let facts = item.facts ?? null;
  const links = item.photoLinks ?? [];
  let photos: { url: string }[] = [];
  if (item.link && (!links.length || !productName)) {
    const p = await readPage(item.link, Boolean(own.length && productName));
    // Stored here already: savePhotos downloads public links only, and would refuse them.
    if (!links.length) photos = p.photos.map((url) => ({ url }));
    productName = productName || p.title;
    facts = [facts, p.facts].filter(Boolean).join('\n').slice(0, 4000) || null;
  }
  if (!productName) throw new Error('No product name, and the product page did not give one.');
  if (links.length) photos = await savePhotos(links);
  if (own.length) photos = withOwn(photos.map((p) => p.url), own).map((url) => ({ url }));
  if (!photos.length) throw new Error('No product photo could be downloaded.');
  return { productName, facts, photos };
}

async function importItem(batch: typeof videoBatches.$inferSelect, i: number, item: BatchItem): Promise<void> {
  const batchId = batch.id;
  const o = batch.options;
  try {
    let projectId = item.projectId ?? null;
    if (!projectId) {
      await setItem(batchId, i, { status: 'preparing', error: null });
      const { validateVideoLink } = await import('./download');
      const sourceUrl = validateVideoLink(item.videoLink ?? '');
      const match = await libraryMatch(batch.brandId, [item.link, ...(item.photoLinks ?? [])]);
      const { productName, facts, photos } = await importProduct(item, match.photos);
      const adKind = item.adKind ?? ((['social', 'ugc', 'vsl'] as const).find((k) => k === o.adKind) ?? 'social');
      const [project] = await db
        .insert(socialProjects)
        .values({
          brandId: batch.brandId,
          name: (item.name || `${productName} clone`).slice(0, 140),
          productName,
          brief: [o.notes, item.brief].filter(Boolean).join('\n') || null,
          aspectRatio: '9:16',
          styleId: 'hyper-realism',
          adKind,
          productFacts: facts,
          productId: match.id,
          talent: o.talent ?? null,
          textMode: adKind === 'social' ? 'onscreen' : 'captions',
          referenceVideoUrl: '',
          sourceUrl,
          durationS: 0,
          photos,
          status: 'downloading',
          batchId,
          createdBy: batch.createdBy,
        })
        .returning({ id: socialProjects.id });
      projectId = project.id;
      // The row's channel column: tags on the project, carried to its run.
      if (item.channelIds?.length) await tagVideo(batch.brandId, { projectId }, item.channelIds, batch.createdBy);
      await setItem(batchId, i, { projectId, productName, photos, facts });
      const { analyzeProject } = await import('./project');
      track(projectId, () => analyzeProject(projectId!));
    }

    // Analysed and planned (or failed), then made into a run with the batch's models.
    let [p] = await db.select({ status: socialProjects.status, runId: socialProjects.runId, error: socialProjects.error }).from(socialProjects).where(eq(socialProjects.id, projectId));
    let readFails = 0;
    for (const until = Date.now() + PLAN_TIMEOUT_MS; p && !p.runId && p.status !== 'ready' && p.status !== 'failed'; ) {
      if (Date.now() > until) throw new Error('Still analysing after 30 minutes — open the project to retry.');
      if (!isWorking(projectId)) throw new Error('The analysis stopped (the app restarted) — open the project to retry.');
      await new Promise((r) => setTimeout(r, POLL_MS));
      // One failed read is not a failed row: the analysis goes on (a dropped database
      // connection failed test 8's only row on 2026-12-19 while it was analysing fine).
      try {
        [p] = await db.select({ status: socialProjects.status, runId: socialProjects.runId, error: socialProjects.error }).from(socialProjects).where(eq(socialProjects.id, projectId));
        readFails = 0;
      } catch (err) {
        if (++readFails >= 5) throw err;
        console.warn(`[batch] ${batchId}: could not read the project (${readFails}), trying again:`, err instanceof Error ? err.message : err);
      }
    }
    if (!p) throw new Error('The project was deleted.');
    if (p.status === 'failed') throw new Error(p.error ?? 'The analysis failed.');
    let runId = p.runId;
    if (!runId) {
      const { createSocialRun } = await import('./build');
      runId = (await createSocialRun(projectId, { imageProvider: item.imageModel ?? o.imageProvider ?? null, videoProvider: item.videoModel ?? o.videoProvider ?? null })).runId;
      // "Auto approve": the frames are approved on their own once they pass the checks (lib/queue/autoFix.ts).
      if (item.autoApprove ?? o.autoApprove === 'yes') {
        const { saveRounds } = await import('../queue/qcRounds');
        await saveRounds(runId, { autoApprove: true });
      }
    }
    await db.update(runs).set({ batchId, ...(batch.createdBy ? { createdBy: batch.createdBy } : {}) }).where(eq(runs.id, runId));
    await setItem(batchId, i, { status: 'created', error: null });

    // One at a time: wait for this run's frames (the frame review), then the next row starts.
    for (const until = Date.now() + FRAMES_TIMEOUT_MS; Date.now() < until; ) {
      const [r] = await db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId));
      if (!r || !BEFORE_REVIEW.has(r.status)) return;
      const [b] = await db.select({ status: videoBatches.status }).from(videoBatches).where(eq(videoBatches.id, batchId));
      if (b?.status !== 'running') return;
      await new Promise((res) => setTimeout(res, POLL_MS));
    }
  } catch (err) {
    await setItem(batchId, i, { status: 'failed', error: err instanceof Error ? err.message : String(err) });
  }
}

/** Photo links downloaded (public addresses only, 15MB each) and stored as product photos; the ones that fail are skipped. */
async function savePhotos(links: string[]): Promise<{ url: string }[]> {
  const { fetchUpload } = await import('../api/fetchUrl');
  const { saveProductPhoto } = await import('./project');
  const out: { url: string }[] = [];
  for (const link of links.slice(0, 10)) {
    try {
      const file = await fetchUpload(link, { kind: 'image', maxBytes: 15 * 1024 * 1024 });
      out.push({ url: await saveProductPhoto(Buffer.from(await file.arrayBuffer()), file.name) });
    } catch (err) {
      console.warn(`[import] photo ${link.slice(0, 100)} skipped: ${err instanceof Error ? err.message : err}`);
    }
  }
  return out;
}
