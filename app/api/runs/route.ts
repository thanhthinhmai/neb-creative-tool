import { NextResponse } from 'next/server';
import { modelChoiceProblem, normalizeImageChoice, normalizeVideoChoice } from '@/lib/providers/catalog';
import { scriptProblemMessage } from '@/lib/domain/scriptCheck';
import { and, desc, eq, inArray, notInArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { runs, references } from '@/lib/db/schema';
import * as credits from '@/lib/db/credits';
import { quoteRun } from '@/lib/domain/quote';
import { getStyle, EXPLAINER_AUTO, EXPLAINER_OFF, CHARACTER_OFF } from '@/lib/domain/styles';
import { getVoice, SPEED_OPTIONS } from '@/lib/domain/voices';
import { PACES, type Pace } from '@/lib/domain/segmenter';
import { stampCreator } from '@/lib/library/creator';
import { currentUser } from '@/lib/auth/server';
import { visibleRunSql, viewerOf } from '@/lib/channels/access';
import { withIdempotency } from '@/lib/api/idempotency';
import { viaClaudeCode } from '@/lib/claudeCode/structured';
import { idList } from '@/lib/channels/input';
import { tagVideo } from '@/lib/channels/targets';

export async function GET() {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ runs: [], balance: 0 });

  const rows = await db
    .select()
    .from(runs)
    // Script ads only: Social clones (voiceId "social") and Edit video uploads ("upload") have their own pages.
    // A member: theirs and the ones tagged to the channels they manage (lib/channels/access.ts).
    .where(and(eq(runs.brandId, brand.id), notInArray(runs.voiceId, ['social', 'upload']), visibleRunSql(viewerOf(await currentUser()), 'runs')))
    .orderBy(desc(runs.createdAt))
    .limit(25);

  return NextResponse.json({ runs: rows, balance: await credits.balance(brand.id) });
}

async function postHandler(req: Request) {
  const brand = await currentBrand();
  if (!brand) {
    return NextResponse.json({ error: 'No brand configured. Run: npm run seed' }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const script = String(body?.script ?? '').trim();
  const speed = Number(body?.speed);
  const characterStyleId = String(body?.characterStyleId ?? '');
  const explainerOverride = String(body?.explainerOverride ?? EXPLAINER_AUTO);
  const voiceId = String(body?.voiceId ?? '');
  const aspectRatio = String(body?.aspectRatio ?? '9:16');
  const mode = body?.mode === 'review_prompts' ? 'review_prompts' : 'full_auto';
  const pace: Pace = PACES.some((p) => p.id === body?.pace) ? body.pace : 'calm';
  const requestedRefs = Array.isArray(body?.referenceIds) ? body.referenceIds.map(String) : [];
  // The run's own image and video models (lib/providers/catalog.ts); null = the environment's.
  const imageProvider = normalizeImageChoice(typeof body?.imageProvider === 'string' ? body.imageProvider : null);
  const videoProvider = normalizeVideoChoice(typeof body?.videoProvider === 'string' ? body.videoProvider : null);

  // Validate everything that the quote depends on, because the quote is what
  // we are about to hold real money against.
  if (!script) return NextResponse.json({ error: 'script is required' }, { status: 400 });
  const modelProblem = await modelChoiceProblem(imageProvider, videoProvider);
  if (modelProblem) return NextResponse.json({ error: modelProblem }, { status: 400 });
  const formatting = scriptProblemMessage(script);
  if (formatting) return NextResponse.json({ error: formatting }, { status: 400 });
  // "off" is a valid character choice (an all-explainer ad), not an unknown id.
  if (characterStyleId !== CHARACTER_OFF && !getStyle(characterStyleId)) {
    return NextResponse.json({ error: `unknown character style "${characterStyleId}"` }, { status: 400 });
  }
  // The wizard greys this pair out, but the API is the real gate: a request
  // with both axes off has no style to draw anything in.
  if (characterStyleId === CHARACTER_OFF && explainerOverride === EXPLAINER_OFF) {
    return NextResponse.json(
      { error: 'character and explainer styles cannot both be off' },
      { status: 400 },
    );
  }
  if (
    explainerOverride !== EXPLAINER_AUTO &&
    explainerOverride !== EXPLAINER_OFF &&
    !getStyle(explainerOverride)
  ) {
    return NextResponse.json({ error: `unknown explainer style "${explainerOverride}"` }, { status: 400 });
  }
  if (!getVoice(voiceId)) {
    return NextResponse.json({ error: `unknown voice "${voiceId}"` }, { status: 400 });
  }
  // Validated against the offered options, not a loose range: a speed the
  // provider cannot deliver must be refused BEFORE any credit is held, or the
  // quote describes a read that will never be produced.
  if (!SPEED_OPTIONS.includes(speed as (typeof SPEED_OPTIONS)[number])) {
    return NextResponse.json(
      { error: `speed must be one of ${SPEED_OPTIONS.join(', ')}` },
      { status: 400 },
    );
  }
  if (!['9:16', '1:1', '16:9'].includes(aspectRatio)) {
    return NextResponse.json({ error: `unsupported aspect ratio "${aspectRatio}"` }, { status: 400 });
  }

  // Only this brand's own references, so an id from elsewhere cannot be pulled
  // into a run. Silently dropping unknown ids would hide a broken picker, so a
  // bad id is refused.
  let referenceIds: string[] = [];
  if (requestedRefs.length) {
    const owned = await db
      .select({ id: references.id })
      .from(references)
      .where(and(eq(references.brandId, brand.id), inArray(references.id, requestedRefs)));
    if (owned.length !== requestedRefs.length) {
      return NextResponse.json({ error: 'unknown reference image' }, { status: 400 });
    }
    referenceIds = owned.map((r) => r.id);
  }

  // Recompute the quote server-side rather than trusting whatever the client
  // was shown — the dialog it saw came from the same function, so an honest
  // client gets an identical number and a tampered one gets corrected.
  const quote = quoteRun({ script, speed, voiceId, pace, models: { imageProvider, videoProvider, claudePlan: await viaClaudeCode().catch(() => false) } });

  const [created] = await db
    .insert(runs)
    .values({
      brandId: brand.id,
      name: String(body?.name ?? 'Untitled run').slice(0, 120),
      script,
      characterStyleId,
      explainerOverride,
      voiceId,
      speed,
      brief: body?.brief ? String(body.brief) : null,
      aspectRatio: aspectRatio as '9:16' | '1:1' | '16:9',
      mode,
      referenceIds,
      pace,
      imageProvider,
      videoProvider,
      status: 'awaiting_confirmation',
      estimate: quote.estimate,
    })
    .returning({ id: runs.id });
  await stampCreator('run', created.id);

  // The gate. If this throws, nothing was generated and nothing was charged.
  try {
    await credits.hold({
      brandId: brand.id,
      amount: quote.hold,
      runId: created.id,
      reason: `script to ads: ${mode}`,
    });
  } catch (err) {
    await db.delete(runs).where(eq(runs.id, created.id));
    if (err instanceof credits.InsufficientCredits) {
      return NextResponse.json(
        { error: err.message, available: err.available, required: err.required },
        { status: 402 },
      );
    }
    throw err;
  }

  // Queued, not started. A separate worker claims it — so a crashed web process
  // cannot strand a run that has already been paid for.
  await db.update(runs).set({ status: 'queued' }).where(eq(runs.id, created.id));

  // The channels it is meant for (the script wizard's Channels field): tags on the run. Ours only; others are dropped.
  const channelIds = idList(body?.channelIds).slice(0, 20);
  if (channelIds.length) await tagVideo(brand.id, { runId: created.id }, channelIds, (await currentUser())?.id ?? null);

  return NextResponse.json({ id: created.id, estimate: quote.estimate });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
