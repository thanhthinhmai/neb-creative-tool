import { NextResponse } from 'next/server';
import { and, eq, like } from 'drizzle-orm';
import { db } from '@/lib/db';
import { staticAds } from '@/lib/db/schema';
import { designFromReference, moreHeadlines, renderAndCheck, retryClone } from '@/lib/static/clone';
import { withSpecDefaults } from '@/lib/static/compose';
import { notFound, staticInBrand } from '@/lib/api/guard';
import { checkStaticAd } from '@/lib/static/qc';
import { proposeFix } from '@/lib/static/qcfix';
import { restoreVersion } from '@/lib/static/versions';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * Errors the lib functions throw that are not an outside service failing:
 * answered with their own status, everything else stays a 502.
 */
const KNOWN: [RegExp, number][] = [
  [/^No such (ad|version)\.$/, 404],
  [/^The check found nothing to fix\.$/, 409],
  [/^This ad has no design to render\.$/, 409],
  [/^The (reference ad|product) is missing — clone it again\.$/, 409],
  [/^Unknown image model /, 400],
];
const statusOf = (message: string) => KNOWN.find(([re]) => re.test(message))?.[1] ?? 502;

/** "Name · V3" → "Name": the base a new variant is numbered from. */
const baseName = (name: string) => name.replace(/\s·\sV\d+$/, '');

/** The next free V-numbers for variants of this ad's base name (never a name already used). */
async function nextVariantNumbers(brandId: string, name: string, count: number): Promise<number[]> {
  const base = baseName(name);
  const rows = await db
    .select({ name: staticAds.name })
    .from(staticAds)
    .where(and(eq(staticAds.brandId, brandId), like(staticAds.name, `${base.replace(/[%_\\]/g, (c) => `\\${c}`)} · V%`)));
  let n = Math.max(1, ...rows.map((x) => Number(/ · V(\d+)$/.exec(x.name)?.[1] ?? 0)));
  return Array.from({ length: count }, () => ++n);
}

/**
 * A cloned ad's actions, { action, ... }:
 *   redesign   Claude's different take on the same reference (the current design is kept to undo to)
 *   undo       back to the design before the last redesign
 *   headlines  more headline/subhead pairs to try (nothing changes until one is picked)
 *   check      the QC check of the rendered files again
 *   variants   { pairs: [{headline, subhead}] } — a copy of this ad per pair, each rendered
 *   restore    { versionId } — put an earlier render back (the current one is kept as a version)
 *   retry      a failed or stuck clone back in the queue, carrying on from where it stopped
 */
async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const ad = await staticInBrand(id);
  if (!ad) return notFound('not found');
  const body = await req.json().catch(() => ({}));
  const product = ad.product ? { url: ad.product.url ?? '', ...ad.product } : null;
  try {
    switch (body.action) {
      case 'retry': {
        if (ad.kind !== 'composite') return NextResponse.json({ error: 'Nothing to retry on this ad.' }, { status: 400 });
        // A working ad younger than the stale limit is really running; an older one is stuck and may be retried.
        if (ad.status === 'working' && Date.now() - new Date(ad.updatedAt).getTime() < 10 * 60_000)
          return NextResponse.json({ error: 'It is still being made.' }, { status: 409 });
        // Through the queue, like every clone: never alongside a batch, never twice at once.
        await retryClone(id);
        break;
      }
      case 'restore': {
        const versionId = String(body.versionId ?? '');
        if (!(ad.versions ?? []).some((v) => v.id === versionId)) return notFound('No such version.');
        await restoreVersion(id, versionId);
        break;
      }
      case 'duplicate': {
        // A copy of the ad — an upload ad's variant — with its words changed ({ layout }); the editor exports it.
        const [n] = await nextVariantNumbers(ad.brandId, ad.name, 1);
        const [copy] = await db
          .insert(staticAds)
          .values({
            brandId: ad.brandId,
            name: `${baseName(ad.name)} · V${n}`.slice(0, 160),
            language: ad.language,
            sizes: ad.sizes,
            imageUrl: ad.imageUrl,
            kind: ad.kind,
            layout: body.layout && typeof body.layout === 'object' ? body.layout : ad.layout,
            spec: ad.spec,
            referenceUrl: ad.referenceUrl,
            referenceLink: ad.referenceLink,
            product: ad.product,
            sourceRunId: ad.sourceRunId,
            sourceSegmentId: ad.sourceSegmentId,
          })
          .returning();
        return NextResponse.json({ ad: copy });
      }
      case 'qcfix': {
        // Proposed only: the editor shows it and the user applies it or not.
        if (!ad.qc?.issues?.length) return NextResponse.json({ error: 'The check found nothing to fix.' }, { status: 409 });
        return NextResponse.json({ proposal: await proposeFix(ad) });
      }
      case 'useCard': {
        // Another card of a carousel reference: the design is made again from it.
        const url = String(body.url ?? '');
        if (!ad.referenceOptions?.includes(url) || !product) return NextResponse.json({ error: 'That card is not part of this reference.' }, { status: 400 });
        const { spec } = await designFromReference(url, product, null, null, { language: ad.language });
        await db.update(staticAds).set({ referenceUrl: url, previousSpec: ad.spec, spec: spec as unknown as Record<string, unknown>, updatedAt: new Date() }).where(eq(staticAds.id, id));
        await renderAndCheck(id, 'before switching to another carousel card');
        break;
      }
      case 'check': {
        const report = await checkStaticAd(id);
        if (!report) return NextResponse.json({ error: 'Export the ad first, and give the product facts.' }, { status: 400 });
        break;
      }
      case 'headlines': {
        if (!ad.referenceUrl || !product || !ad.spec) return NextResponse.json({ error: 'Only a cloned ad has headline options.' }, { status: 400 });
        return NextResponse.json({ options: await moreHeadlines(ad.referenceUrl, product, withSpecDefaults(ad.spec), ad.language) });
      }
      case 'redesign': {
        if (!ad.referenceUrl || !product || !ad.spec) return NextResponse.json({ error: 'Only a cloned ad can be redesigned.' }, { status: 400 });
        const { spec } = await designFromReference(ad.referenceUrl, product, withSpecDefaults(ad.spec), null, { language: ad.language });
        await db.update(staticAds).set({ previousSpec: ad.spec, spec: spec as unknown as Record<string, unknown>, updatedAt: new Date() }).where(eq(staticAds.id, id));
        await renderAndCheck(id, 'before a redesign');
        break;
      }
      case 'undo': {
        if (!ad.previousSpec) return NextResponse.json({ error: 'Nothing to undo.' }, { status: 400 });
        // Checked before the design is swapped: the render needs the product's photos.
        if (!ad.product) return NextResponse.json({ error: 'This ad has no design to render.' }, { status: 409 });
        await db.update(staticAds).set({ spec: ad.previousSpec, previousSpec: ad.spec, updatedAt: new Date() }).where(eq(staticAds.id, id));
        await renderAndCheck(id, 'before undoing a redesign');
        break;
      }
      case 'variants': {
        if (!ad.spec || !product) return NextResponse.json({ error: 'Only a cloned ad has variants.' }, { status: 400 });
        const pairs = (Array.isArray(body.pairs) ? body.pairs : []).slice(0, 6) as { headline: string; subhead: string }[];
        if (!pairs.length) return NextResponse.json({ error: 'Pick at least one headline.' }, { status: 400 });
        const base = withSpecDefaults(ad.spec);
        const made: string[] = [];
        const numbers = await nextVariantNumbers(ad.brandId, ad.name, pairs.length);
        for (const [i, p] of pairs.entries()) {
          const spec = { ...base, words: { ...base.words, headline: String(p.headline ?? ''), subhead: String(p.subhead ?? base.words.subhead) } };
          const [copy] = await db
            .insert(staticAds)
            .values({
              brandId: ad.brandId,
              name: `${baseName(ad.name)} · V${numbers[i]}`.slice(0, 160),
              language: ad.language,
              sizes: ad.sizes,
              imageUrl: ad.imageUrl,
              kind: 'composite',
              spec: spec as unknown as Record<string, unknown>,
              referenceUrl: ad.referenceUrl,
              referenceLink: ad.referenceLink,
              product: ad.product,
              status: 'working',
            })
            .returning({ id: staticAds.id });
          made.push(copy.id);
        }
        // Rendered one after another in the background; each shows "Being made…" until then.
        void (async () => {
          for (const vid of made) {
            try {
              await db.update(staticAds).set({ updatedAt: new Date() }).where(eq(staticAds.id, vid));
              await renderAndCheck(vid);
              await db.update(staticAds).set({ status: 'ready' }).where(eq(staticAds.id, vid));
            } catch (err) {
              await db.update(staticAds).set({ status: 'failed', error: err instanceof Error ? err.message : String(err) }).where(eq(staticAds.id, vid));
            }
          }
        })();
        return NextResponse.json({ ids: made });
      }
      default:
        return NextResponse.json({ error: 'unknown action' }, { status: 400 });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: statusOf(message) });
  }
  const [updated] = await db.select().from(staticAds).where(eq(staticAds.id, id));
  return NextResponse.json({ ad: updated });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
