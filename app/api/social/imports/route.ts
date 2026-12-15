import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { currentUser } from '@/lib/auth/server';
import { linkProblem, MAX_IMPORT, rowProblems, type ImportRow } from '@/lib/social/importFile';
import { startImport } from '@/lib/social/batch';
import { modelChoiceProblem, normalizeImageChoice, normalizeVideoChoice } from '@/lib/providers/catalog';
import { withIdempotency } from '@/lib/api/idempotency';
import { idList } from '@/lib/channels/input';
import { ownChannelIds } from '@/lib/channels/targets';

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * Start an import: the rows read from a file (POST /api/social/imports/parse), as the user
 * kept them. JSON { name, rows, options: { imageProvider, videoProvider, adKind, notes, talent } }; a row's channelIds
 * (as the parse matched its channel column) tag its video for those of our channels.
 * → 202 { batchId }. Rows with a problem are refused (the whole request), so what starts is
 * what was shown. Each row becomes its own clone, one after another (lib/social/batch.ts).
 */
async function postHandler(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const body = await req.json().catch(() => null);
  const raw: unknown[] = Array.isArray(body?.rows) ? body.rows : [];
  if (!raw.length) return NextResponse.json({ error: 'No videos to make.' }, { status: 400 });
  if (raw.length > MAX_IMPORT) return NextResponse.json({ error: `At most ${MAX_IMPORT} videos in one import.` }, { status: 400 });
  const rows: Omit<ImportRow, 'line' | 'imageModelText' | 'videoModelText' | 'channelText'>[] = raw.map((x) => {
    const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const kind = str(r.adKind, 10);
    return {
      videoLink: str(r.videoLink, 2000),
      productName: str(r.productName, 140),
      productLink: /^https?:\/\//i.test(str(r.productLink, 2000)) ? str(r.productLink, 2000) : '',
      photoLinks: (Array.isArray(r.photoLinks) ? r.photoLinks : []).map((u) => str(u, 2000)).filter((u) => /^https?:\/\//i.test(u)).slice(0, 10),
      adKind: kind === 'social' || kind === 'ugc' || kind === 'vsl' ? kind : null,
      name: str(r.name, 140),
      brief: str(r.brief, 2000),
      facts: str(r.facts, 4000),
      imageModel: normalizeImageChoice(str(r.imageModel, 200) || null),
      videoModel: normalizeVideoChoice(str(r.videoModel, 200) || null),
      autoApprove: typeof r.autoApprove === 'boolean' ? r.autoApprove : null,
      channelIds: idList(r.channelIds).slice(0, 20),
    };
  });
  const o = body?.options && typeof body.options === 'object' ? (body.options as Record<string, unknown>) : {};
  const options = Object.fromEntries(
    ['imageProvider', 'videoProvider', 'adKind', 'notes', 'talent'].map((k) => [k, typeof o[k] === 'string' && o[k] && o[k] !== 'default' ? String(o[k]).slice(0, 600) : null]),
  );
  // "yes" / null: the choice for rows whose file says neither (Auto approve column empty).
  options.autoApprove = o.autoApprove === true || o.autoApprove === 'yes' ? 'yes' : null;
  for (const [i, r] of rows.entries()) {
    const p = rowProblems(r, linkProblem);
    // Each row with the models it will really use (its own, else the import's): known and ready.
    const models = await modelChoiceProblem(r.imageModel ?? normalizeImageChoice(options.imageProvider), r.videoModel ?? normalizeVideoChoice(options.videoProvider));
    if (models) p.push(models);
    if (r.channelIds.length && (await ownChannelIds(brand.id, r.channelIds)).length < r.channelIds.length) p.push('a channel is not one of Our channels (reload the file)');
    if (p.length) return NextResponse.json({ error: `Video ${i + 1}: ${p.join('; ')}.` }, { status: 400 });
  }
  const user = await currentUser().catch(() => null);
  const { batchId } = await startImport({
    brandId: brand.id,
    name: str(body?.name, 120) || `Import · ${new Date().toLocaleDateString('en-GB')}`,
    rows,
    options,
    createdBy: user?.id ?? null,
  });
  return NextResponse.json({ batchId }, { status: 202 });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
