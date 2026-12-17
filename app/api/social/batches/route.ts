import { NextResponse } from 'next/server';
import { and, desc, eq } from 'drizzle-orm';
import { currentBrand } from '@/lib/db/brand';
import { db } from '@/lib/db';
import { videoBatches } from '@/lib/db/schema';
import { notFound, requestViewer, templateInBrand } from '@/lib/api/guard';
import { visibleBatchSql, visibleProjectIds } from '@/lib/channels/access';
import { seesAll } from '@/lib/channels/rules';
import { currentUser } from '@/lib/auth/server';
import { saveProductPhoto } from '@/lib/social/project';
import { estimateBatch, MAX_BATCH, startBatch } from '@/lib/social/batch';
import { withIdempotency } from '@/lib/api/idempotency';
import { formFiles, readUploads, readForm } from '@/lib/api/fetchUrl';
import { idList } from '@/lib/channels/input';
import { ownChannelIds } from '@/lib/channels/targets';

/**
 * Batches: one template, many products (lib/social/batch.ts).
 *
 *   GET  ?estimate=<templateId>&n=<products>   what it will cost (nothing starts)
 *   GET                                       the brand's batches (and imports), newest first; a member
 *                                             only those they started or that hold a video they may see
 *                                             (lib/channels/access.ts visibleBatchSql)
 *   POST multipart: templateId, name, confirmTotal (the estimate the user saw), options (JSON),
 *        items (JSON [{ productName, link?, facts?, channelIds? }]), photos_<index> files per product
 *        (channelIds: our channels the video is meant for — tags on its project, carried to its run)
 *        → 202 { batchId }. Refused when the estimate changed since it was shown.
 */

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_PHOTO = 15 * 1024 * 1024;

export async function GET(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const q = new URL(req.url).searchParams;
  const templateId = q.get('estimate');
  if (templateId) {
    const n = Math.min(Math.max(1, Number(q.get('n')) || 1), MAX_BATCH);
    if (!(await templateInBrand(templateId))) return notFound('Template not found');
    try {
      return NextResponse.json({ estimate: await estimateBatch(templateId, n), max: MAX_BATCH });
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 404 });
    }
  }
  const viewer = await requestViewer();
  const list = await db
    .select({ id: videoBatches.id, name: videoBatches.name, status: videoBatches.status, items: videoBatches.items, createdAt: videoBatches.createdAt, createdBy: videoBatches.createdBy })
    .from(videoBatches)
    .where(and(eq(videoBatches.brandId, brand.id), visibleBatchSql(viewer, 'video_batches')))
    .orderBy(desc(videoBatches.createdAt))
    .limit(50);
  // A member counts only the products they may see in a batch someone else started (as the batch page shows them).
  const partial = new Set(list.filter((b) => !seesAll(viewer) && b.createdBy !== viewer?.id).map((b) => b.id));
  const seen = new Set(partial.size ? await visibleProjectIds(viewer, list.filter((b) => partial.has(b.id)).flatMap((b) => b.items.map((i) => i.projectId).filter((x): x is string => Boolean(x)))) : []);
  return NextResponse.json({
    batches: list.map(({ createdBy: _by, ...b }) => {
      const items = partial.has(b.id) ? b.items.filter((i) => i.projectId && seen.has(i.projectId)) : b.items;
      return { ...b, items: undefined, products: items.length, created: items.filter((i) => i.status === 'created').length, failed: items.filter((i) => i.status === 'failed').length, hiddenItems: b.items.length - items.length };
    }),
  });
}

async function postHandler(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const form = await readForm(req);
  if (!form) return NextResponse.json({ error: 'bad form' }, { status: 400 });
  const templateId = String(form.get('templateId') ?? '');
  const template = await templateInBrand(templateId);
  if (!template) return notFound('This template no longer exists.');

  let items: { productName?: string; link?: string; facts?: string; channelIds?: unknown }[] = [];
  try {
    items = JSON.parse(String(form.get('items') ?? '[]'));
  } catch {
    return NextResponse.json({ error: 'bad items' }, { status: 400 });
  }
  if (!Array.isArray(items) || !items.length) return NextResponse.json({ error: 'Add at least one product.' }, { status: 400 });
  if (items.length > MAX_BATCH) return NextResponse.json({ error: `At most ${MAX_BATCH} products in one batch.` }, { status: 400 });

  // The user confirmed a total: the batch starts only at that price.
  const estimate = await estimateBatch(templateId, items.length);
  const confirmed = Number(form.get('confirmTotal'));
  if (!Number.isFinite(confirmed) || Math.abs(confirmed - estimate.total) > 0.01) {
    return NextResponse.json({ error: 'The estimate changed since it was shown. Check it again and confirm.', estimate }, { status: 409 });
  }

  let options: Record<string, string | null> = {};
  try {
    const raw = JSON.parse(String(form.get('options') ?? '{}')) as Record<string, unknown>;
    options = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === 'string' && v && v !== 'default' ? v.slice(0, 600) : null]));
  } catch {
    /* defaults */
  }

  // Every product and file checked before any photo is saved (startBatch's own checks, made here first).
  const checked: { productName: string; link: string | null; facts: string | null; channelIds: string[]; files: File[] }[] = [];
  for (const [i, raw] of items.entries()) {
    const it = raw && typeof raw === 'object' ? raw : {};
    // Files or http(s) URLs (downloaded with the same 15MB limit).
    const count = form.getAll(`photos_${i}`).filter((f) => (f instanceof File ? f.size > 0 : String(f).trim() !== '')).length;
    if (count > 10) return NextResponse.json({ error: `Product ${i + 1}: at most 10 photos.` }, { status: 400 });
    const files = await readUploads(() => formFiles(form, `photos_${i}`, { kind: 'image', maxBytes: MAX_PHOTO }));
    if (files instanceof Response) return files;
    if (files.length > 10) return NextResponse.json({ error: `Product ${i + 1}: at most 10 photos.` }, { status: 400 });
    for (const f of files) {
      if (!IMAGE_TYPES.has(f.type)) return NextResponse.json({ error: `"${f.name}" is not PNG, JPEG or WebP.` }, { status: 400 });
      if (f.size > MAX_PHOTO) return NextResponse.json({ error: `"${f.name}" is over 15MB.` }, { status: 400 });
    }
    const productName = String(it.productName ?? '').trim().slice(0, 140);
    const link = typeof it.link === 'string' && /^https?:\/\//.test(it.link.trim()) ? it.link.trim() : null;
    if (!productName && !link) return NextResponse.json({ error: `Product ${i + 1}: give a name or a link.` }, { status: 400 });
    if (!files.length && !link) return NextResponse.json({ error: `Product ${i + 1} (${productName}): add photos or a product link.` }, { status: 400 });
    const asked = idList(it.channelIds);
    const channelIds = await ownChannelIds(brand.id, asked);
    if (channelIds.length < asked.length) return NextResponse.json({ error: `Product ${i + 1}: a channel is not one of Our channels — reload the page.` }, { status: 400 });
    checked.push({ productName, link, facts: typeof it.facts === 'string' ? it.facts.slice(0, 2000) : null, channelIds, files });
  }

  const prepared: { productName: string; link: string | null; facts: string | null; channelIds: string[]; photos: { url: string }[] }[] = [];
  for (const { files, ...it } of checked) {
    const photos: { url: string }[] = [];
    for (const f of files) photos.push({ url: await saveProductPhoto(Buffer.from(await f.arrayBuffer()), f.name) });
    prepared.push({ ...it, photos });
  }

  try {
    const user = await currentUser().catch(() => null);
    const { batchId } = await startBatch({
      brandId: brand.id,
      templateId,
      name: String(form.get('name') ?? '').trim().slice(0, 120) || `${template.name} · batch`,
      items: prepared,
      options,
      estimateTotal: estimate.total,
      createdBy: user?.id ?? null,
    });
    return NextResponse.json({ batchId }, { status: 202 });
  } catch (err) {
    // The products were checked above, so what is left here is unexpected.
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
