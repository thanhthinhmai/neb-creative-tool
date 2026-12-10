import { NextResponse } from 'next/server';
import { currentPriceSheet } from '@/lib/domain/priceSheet';
import { and, asc, desc, eq, lt } from 'drizzle-orm';
import { db } from '@/lib/db';
import { segments, projects, clipAssets, characters, jobs } from '@/lib/db/schema';
import {
  CAPTION_ANIMATIONS,
  CAPTION_CASES,
  CAPTION_FONTS,
  CAPTION_PRESETS,
  CAPTION_TREATMENTS,
  captionLayout,
  parseHeadline,
  type CaptionStyle,
} from '@/lib/domain/captions';
import { PLAYBACK_SPEEDS, isPlaybackSpeed } from '@/lib/domain/playbackSpeed';
import { shotCosts } from '@/lib/queue/shotCosts';
import { runHome } from '@/lib/social/runHome';
import { notFound, runInBrand } from '@/lib/api/guard';

const STALL_MS = 15_000;

/** A colour as the renderer reads it (lib/render/captions.ts): '#RRGGBB', '#RRGGBBAA' or 'transparent'. */
const COLOUR = /^(transparent|#?[0-9a-f]{6}([0-9a-f]{2})?)?$/i;

/**
 * The caption style as sent, checked field by field against the closed lists
 * in lib/domain/captions.ts, or the reason it is refused. Only the known
 * fields are kept — the layout copied from a reference (words per caption,
 * place, size, timing) too, when in range.
 */
function parseCaptionStyle(value: unknown): CaptionStyle | string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'captionStyle must be an object';
  const v = value as Record<string, unknown>;
  const oneOf = (field: string, list: readonly string[]) =>
    typeof v[field] === 'string' && list.includes(v[field] as string) ? null : `captionStyle.${field} must be one of ${list.join(', ')}`;
  const bad =
    oneOf('font', CAPTION_FONTS) ??
    oneOf('treatment', CAPTION_TREATMENTS) ??
    oneOf('animation', CAPTION_ANIMATIONS) ??
    oneOf('case', CAPTION_CASES) ??
    (['fill', 'outline', 'background'] as const)
      .map((f) => (typeof v[f] === 'string' && COLOUR.test(v[f] as string) ? null : `captionStyle.${f} must be a colour like #FFFFFF or "transparent"`))
      .find(Boolean) ??
    (typeof v.opacity === 'number' && v.opacity >= 0 && v.opacity <= 1 ? null : 'captionStyle.opacity must be a number from 0 to 1');
  if (bad) return bad;
  return {
    font: v.font,
    treatment: v.treatment,
    animation: v.animation,
    case: v.case,
    fill: v.fill,
    outline: v.outline,
    background: v.background,
    opacity: v.opacity,
    ...captionLayout(v),
    // Copied on-screen text in this style instead of the reference's look; anything else = the reference's.
    ...(v.overlayLook === 'caption' ? { overlayLook: 'caption' as const } : {}),
  } as CaptionStyle;
}

/** Everything the editor needs in one request. */
export async function GET(_req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;

  const run = await runInBrand(runId);
  if (!run) return notFound('not found');

  const [segs, assets, chars, proj, stalled] = await Promise.all([
    db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index)),
    db.select().from(clipAssets).where(eq(clipAssets.runId, runId)).orderBy(desc(clipAssets.createdAt)),
    db.select().from(characters).where(eq(characters.runId, runId)),
    db.select().from(projects).where(eq(projects.runId, runId)),
    // The web app only ever enqueues; a separate `npm run worker` process does
    // the work. A worker polls every second, so a job still queued after
    // STALL_MS means none is running (or all are busy on a full run) — and
    // without saying so the editor just spins forever.
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.runId, runId),
          eq(jobs.status, 'queued'),
          lt(jobs.createdAt, new Date(Date.now() - STALL_MS)),
        ),
      )
      .limit(1),
  ]);

  // A run that never reached "Building Editor" still opens, just empty.
  // Two first opens at once: one insert wins (projects_run_uidx), the other reads it.
  const project =
    proj[0] ??
    (await db
      .insert(projects)
      .values({
        runId,
        captionStyle: CAPTION_PRESETS[0].style as unknown as Record<string, unknown>,
        headline: null,
      })
      .onConflictDoNothing()
      .returning())[0] ??
    (await db.select().from(projects).where(eq(projects.runId, runId)))[0];

  // The price sheet travels with the editor so the modal prices an operation
  // from the same figures the server will charge — it cannot read server env.
  return NextResponse.json({
    run,
    segments: segs,
    assets,
    characters: chars,
    project,
    prices: currentPriceSheet(run),
    // What each shot has cost and whether it keeps failing the same way (lib/queue/shotCosts.ts).
    costs: await shotCosts(runId).catch(() => ({})),
    // Social clone or script ad: where "back" goes.
    home: await runHome(run),
    waitingForWorker: stalled.length > 0,
  });
}

/** Autosave for caption styling, headline and music. Nothing here generates. */
export async function PATCH(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  if (!(await runInBrand(runId))) return notFound('not found');
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'bad body' }, { status: 400 });

  // Everything is checked before anything is written.
  const patch: Record<string, unknown> = { updatedAt: new Date() };
  if (body.captionStyle != null) {
    const style = parseCaptionStyle(body.captionStyle);
    if (typeof style === 'string') return NextResponse.json({ error: style }, { status: 400 });
    patch.captionStyle = style;
  }
  // Stored exactly as the renderer will read it: trimmed, capped, or null.
  if ('headline' in body) patch.headline = parseHeadline(body.headline);
  if ('musicUrl' in body) {
    // The renderer only mixes a file of ours (lib/storage.ts localPath): null or /generated/<file>.
    const url = body.musicUrl;
    if (url !== null && !(typeof url === 'string' && /^\/generated\/[^/\\]+$/.test(url) && !url.includes('..'))) {
      return NextResponse.json({ error: 'musicUrl must be null or a /generated/… file (upload with POST …/music)' }, { status: 400 });
    }
    patch.musicUrl = url;
  }
  if ('speed' in body) {
    if (!isPlaybackSpeed(body.speed)) {
      return NextResponse.json({ error: `speed must be one of ${PLAYBACK_SPEEDS.join(', ')}` }, { status: 400 });
    }
    patch.speed = body.speed;
  }
  if (Object.keys(patch).length === 1) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });

  const [updated] = await db
    .update(projects)
    .set(patch)
    .where(eq(projects.runId, runId))
    .returning();

  if (!updated) return NextResponse.json({ error: 'no project for run' }, { status: 404 });
  return NextResponse.json({ project: updated });
}
