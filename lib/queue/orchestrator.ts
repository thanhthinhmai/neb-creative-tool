import { and, eq, inArray } from 'drizzle-orm';
import { atOnce } from '../accounts/atOnce';
import { classifyVendorError } from '../domain/vendorErrors';
import { withReferenceGuide } from '../domain/compose';
import { characterPortraits } from './identity';
import { db } from '../db';
import { runs, segments as segmentsTable, characters, projects, references, socialProjects } from '../db/schema';
import { notifyRun } from '../notify/runs';
import { DEFAULT_MUSIC_VOLUME } from '../render/music';
import * as credits from '../db/credits';
import { providers, imageProviderFor, replicaImageProviderFor, videoProviderFor } from '../providers';
import { OpenAIImageProvider } from '../providers/openai';
import { segmentAudio } from '../domain/segmenter';
import { planScenes } from '../planner/plan';
import { getStyle, resolveStyleId } from '../domain/styles';
import { getVoice } from '../domain/voices';
import { composeFramePrompt, composeAnimationPrompt } from '../domain/compose';
import { estimateRun, llmUsd } from '../domain/pricing';
import { currentPriceSheet } from '../domain/priceSheet';
import { settleRun } from '../domain/quote';
import { CAPTION_PRESETS } from '../domain/captions';
import { captionStyleForProject, measureProjectCaptions } from '../social/captionLook';
import { makeKenBurnsClip, KENBURNS_VERSION, type PhotoMove } from '../render/kenburns';
import { removeLetterbox } from '../render/letterbox';
import { drawReplicaFrames, fitClipToShot } from '../social/replica';
import { pullOutScale } from '../social/pullOut';
import { stillShotClip } from '../social/stillClip';
import { adRefsFor, avoidNamesFor, checkAdShotFrames, checkClip, checkFrames, checkShotFrames, qcFlags, runReference, shotWindow } from '../social/clipQc';
import { withClipHistory } from '../social/clipHistory';
import { assessMotion } from '../social/motionRisk';
import { readAutoFixSettings } from '../settings/autoFix';
import { isCancelled, runCancellable, throwIfCancelled, watchForStop } from '../providers/cancel';
import { save, localPath, persistRemote } from '../storage';
import { noteStage } from '../runMetrics';
import { RUN_STAGES, type GenLength, type RunStage, type StageProgress } from '../domain/types';

/**
 * The run state machine.
 *
 * Six stages, strictly ordered, exactly as the reference product surfaces them:
 *
 *   Voiceover -> Planning -> Images -> Videos -> Building Editor -> Opening Editor
 *
 * Two of those stages fan out over every segment; the rest are single steps.
 * Nothing here is agentic and nothing decides what to do next — the order is
 * fixed and the only branch is `review_prompts`, which halts after Planning so
 * a human can edit the plan before any image or video credit is spent.
 *
 * That determinism is the product. It is why a 2-minute ad lands in ~9 minutes
 * instead of "some number of model turns from now", and why the credit estimate
 * shown before the run can be trusted.
 */

const IMAGE_CONCURRENCY = Number(process.env.IMAGE_CONCURRENCY ?? 8);
/**
 * Frames at a time when the run draws with the OpenAI API (an API key): no
 * account pace and no one-job-per-window limit there, only the key's own rate
 * limit (429s are retried), so more in flight finishes a long run sooner.
 */
const OPENAI_IMAGE_CONCURRENCY = Number(process.env.OPENAI_IMAGE_CONCURRENCY ?? 16);


/** Bounded-concurrency map. Vendors rate-limit; unbounded fan-out just fails. */
async function pMap<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      try {
        results[i] = { status: 'fulfilled', value: await fn(items[i], i) };
      } catch (reason) {
        results[i] = { status: 'rejected', reason };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

type Stages = Partial<Record<RunStage, StageProgress>>;

async function setStage(runId: string, stage: RunStage, progress: StageProgress): Promise<void> {
  const [row] = await db.select({ stages: runs.stages }).from(runs).where(eq(runs.id, runId));
  const before = ((row?.stages ?? {}) as Stages)[stage]?.state;
  const stages = { ...((row?.stages ?? {}) as Stages), [stage]: progress };
  await db.update(runs).set({ stages, updatedAt: new Date() }).where(eq(runs.id, runId));
  // The stage's start and end, for the run's timings (lib/runMetrics.ts).
  if (before !== progress.state) noteStage(runId, stage, progress.state);
}

function initialStages(): Stages {
  return Object.fromEntries(RUN_STAGES.map((s) => [s, { state: 'waiting' }])) as Stages;
}

export class RunCancelled extends Error {}

async function assertNotCancelled(runId: string): Promise<void> {
  const [row] = await db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId));
  if (row?.status === 'cancelled') throw new RunCancelled('Run was cancelled');
}

/**
 * Drive one run to completion.
 *
 * Every stage is idempotent at the segment level: a re-entry after a crash
 * skips segments that already have their artefact. That matters because this
 * is the expensive part of the system — re-running a stage must never mean
 * re-paying for work that succeeded.
 */
/**
 * Run `work` so that stopping the run reaches the vendors: every vendor call
 * inside sees the run's cancel signal (lib/providers/cancel.ts), fired within
 * a couple of seconds of the run being marked cancelled.
 */
async function cancellableRun(runId: string, work: () => Promise<void>): Promise<void> {
  const watch = watchForStop(async () => {
    const [row] = await db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId));
    return row?.status === 'cancelled';
  });
  try {
    await runCancellable(watch.signal, work);
  } finally {
    watch.stop();
  }
}

export async function executeRun(runId: string): Promise<void> {
  return cancellableRun(runId, () => executeRunInner(runId));
}

async function executeRunInner(runId: string): Promise<void> {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId));
  if (!run) throw new Error(`Run ${runId} not found`);
  if (run.status === 'ready') return;

  const p = providers();

  await db
    .update(runs)
    .set({
      status: 'running',
      startedAt: run.startedAt ?? new Date(),
      stages: initialStages(),
      error: null,
      updatedAt: new Date(),
    })
    .where(eq(runs.id, runId));

  try {
    // ── 1. Voiceover ─────────────────────────────────────────────────────────
    // First, because the audio master is the source of truth for all timing.
    await setStage(runId, 'voiceover', { state: 'working', submitted: 1, ready: 0 });

    // The run stores the catalogue slot id ("house-f1"); the provider needs its
    // own id. The mock accepted either, so this only surfaced against a real
    // provider — resolve it here, and fail with the slot name rather than an
    // opaque vendor 400.
    const voice = getVoice(run.voiceId);
    if (!voice) throw new Error(`Unknown voice "${run.voiceId}"`);
    if (voice.providerVoiceId.startsWith('TODO_')) {
      throw new Error(
        `Voice "${voice.name}" has no provider id yet. Run: npm run voices:sync`,
      );
    }

    const tts = await p.tts.synthesize({
      text: run.script,
      voiceId: voice.providerVoiceId,
      speed: run.speed,
      wpsHint: voice.wps,
    });
    const plan = segmentAudio(tts.words, run.pace ?? 'calm');
    if (plan.segments.length === 0) throw new Error('Script produced no segments');

    await db
      .update(runs)
      .set({
        audioUrl: tts.audioUrl,
        audioSeconds: tts.durationS,
        words: tts.words,
        updatedAt: new Date(),
      })
      .where(eq(runs.id, runId));

    // Timing rows are written now and never updated again.
    await db.delete(segmentsTable).where(eq(segmentsTable.runId, runId));
    await db.insert(segmentsTable).values(
      plan.segments.map((s) => ({
        runId,
        index: s.index,
        key: s.id,
        role: s.role,
        shotType: 'character' as const, // planning refines this
        startS: s.startS,
        endS: s.endS,
        text: s.text,
        styleId: run.characterStyleId,
        genLength: s.genLength,
        state: 'planned' as const,
      })),
    );
    await setStage(runId, 'voiceover', { state: 'ready', submitted: 1, ready: 1 });
    await assertNotCancelled(runId);

    // ── 2. Planning ──────────────────────────────────────────────────────────
    await setStage(runId, 'planning', { state: 'working' });
    // Reference images chosen in the wizard. The planner is TOLD about them so
    // it writes prompts that place the real product in shot; the images
    // themselves are handed to the image model later, per segment.
    const refs = run.referenceIds.length
      ? await db.select().from(references).where(inArray(references.id, run.referenceIds))
      : [];

    const planned = await planScenes({
      script: run.script,
      brief: run.brief,
      characterStyleId: run.characterStyleId,
      explainerOverride: run.explainerOverride,
      aspectRatio: run.aspectRatio,
      segments: plan.segments,
      referenceNotes: refs.map(
        (r) => `${r.kind}: ${r.label ?? 'untitled'}${r.notes ? ` — ${r.notes}` : ''}`,
      ),
    });

    // The one cost that cannot be recomputed from what the run produced, so it
    // is written down the moment it is known. On the Claude plan nothing is billed per call: 0.
    await db
      .update(runs)
      .set({ plannerUsd: planned.onPlan ? 0 : llmUsd(planned.usage, currentPriceSheet().llm), updatedAt: new Date() })
      .where(eq(runs.id, runId));

    await db.delete(characters).where(eq(characters.runId, runId));
    if (planned.plan.characters.length) {
      await db.insert(characters).values(
        planned.plan.characters.map((c) => ({
          runId,
          key: c.key,
          description: c.description,
        })),
      );
    }

    const byKey = new Map(planned.plan.segments.map((s) => [s.key, s]));
    const charDescriptions = new Map(planned.plan.characters.map((c) => [c.key, c.description]));

    // Continuity: each segment inherits the previous segment sharing its
    // character. That chain is what keeps a face consistent across 20 shots —
    // no embeddings, just the previous good frame handed forward.
    const lastSeenByCharacter = new Map<string, string>();

    for (const s of plan.segments) {
      const fields = byKey.get(s.id);
      if (!fields) continue;
      const styleId = resolveStyleId(
        fields.shotType,
        run.characterStyleId,
        run.explainerOverride,
        fields.explainerStyleId,
      );
      const charDesc = fields.characterKey ? charDescriptions.get(fields.characterKey) : null;

      // The style fragment is appended HERE, never by the planner — that is
      // what stops the look drifting between shots. The planner's own words are
      // kept separately as the "subject" so a later edit or AI fix can rewrite
      // the creative half without touching the style clause.
      const framePrompt = composeFramePrompt({
        subject: fields.framePrompt,
        characterDescription: charDesc,
        styleId,
      });
      const animationPrompt = composeAnimationPrompt({
        subject: fields.animationPrompt,
        styleId,
        // A character shot has the person in it; anything else is kept empty.
        hasPerson: Boolean(fields.characterKey) || fields.shotType === 'character',
        shotSeconds: s.durationS,
      });

      const continuityRef = fields.characterKey
        ? (lastSeenByCharacter.get(fields.characterKey) ?? null)
        : null;
      if (fields.characterKey) lastSeenByCharacter.set(fields.characterKey, s.id);

      await db
        .update(segmentsTable)
        .set({
          shotType: fields.shotType,
          styleId,
          characterKey: fields.characterKey,
          continuityRef,
          productInShot: fields.productInShot,
          productHero: fields.productHero,
          frameSubject: fields.framePrompt,
          animationSubject: fields.animationPrompt,
          framePrompt,
          animationPrompt,
          needsEndFrame: fields.needsEndFrame,
          updatedAt: new Date(),
        })
        .where(and(eq(segmentsTable.runId, runId), eq(segmentsTable.key, s.id)));
    }
    await setStage(runId, 'planning', { state: 'ready' });

    await assertNotCancelled(runId);
    // Review mode draws the frames, then stops for a human. See RunMode.
    await generateMedia(runId, { haltAfterImages: run.mode === 'review_prompts' });
  } catch (err) {
    await failRun(runId, isCancelled(err) ? new RunCancelled() : err);
  }
}

/**
 * Stages 4-6 for a run a human has approved at the frame review.
 *
 * Deliberately NOT executeRun: that starts from the voiceover, re-synthesises
 * the audio and deletes every segment — which would throw away the frames that
 * were just approved and pay for all of them again. generateMedia skips any
 * segment that already has its artefact, so from here it makes only the videos
 * (and a frame for any segment that has none).
 */
export async function resumeRun(
  runId: string,
  opts?: { haltAfterImages?: boolean },
): Promise<void> {
  return cancellableRun(runId, async () => {
    try {
      await generateMedia(runId, opts);
    } catch (err) {
      await failRun(runId, isCancelled(err) ? new RunCancelled() : err);
    }
  });
}

/**
 * Mark the one shot a vendor call is in flight for. Without it a shot went
 * straight from frame_ready to video_ready, so the run page could only say
 * "8 of 9" and never WHICH clip was still being made.
 */
async function markWorking(segmentId: string, state: 'frame_working' | 'video_working'): Promise<void> {
  await db
    .update(segmentsTable)
    .set({ state, updatedAt: new Date() })
    .where(eq(segmentsTable.id, segmentId));
}

/**
 * A run its worker died on (lib/queue/recover.ts): failed with the reason,
 * its shots left "working" put back, what the vendors billed settled — as a
 * failure is. Never throws.
 */
export async function markStranded(runId: string, message: string): Promise<void> {
  await failRun(runId, new Error(message)).catch(() => {});
}

/** Stop a run parked at the frame review, settling what was already spent. */
export async function discardAtReview(runId: string): Promise<void> {
  await failRun(runId, new RunCancelled());
}

/** A run that stopped early: mark it, and settle what the vendors billed. */
async function failRun(runId: string, err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  const cancelled = err instanceof RunCancelled;
  // Nothing is in flight any more. A shot left marked "working" would show a
  // spinner forever and refuse to be regenerated as already busy.
  await db
    .update(segmentsTable)
    .set({ state: 'needs_review', updatedAt: new Date() })
    .where(
      and(
        eq(segmentsTable.runId, runId),
        inArray(segmentsTable.state, ['frame_working', 'video_working']),
      ),
    );
  await db
    .update(runs)
    .set({
      status: cancelled ? 'cancelled' : 'failed',
      error: cancelled ? null : message,
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(runs.id, runId));
  // Charged for what the vendors billed before it stopped, exactly as a
  // finished run is. The old rule refunded everything here — the voiceover,
  // the plan and every frame already paid for at the vendor were given away,
  // so a failure cost the operator money and the user nothing. Whatever was
  // held beyond that is returned by settle().
  await settleIncurred(runId, cancelled ? 'run cancelled' : `run failed: ${message}`);
  if (!cancelled) {
    await notifyRun('run-failed', runId, message);
    throw err;
  }
}

/**
 * Stages 3-6. Split out because review_prompts runs stop after Images and
 * resume here (resumeRun) once a human has approved the frames.
 */
export async function generateMedia(
  runId: string,
  opts?: { haltAfterImages?: boolean },
): Promise<void> {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId));
  if (!run) throw new Error(`Run ${runId} not found`);
  // This run's own models if it picked them in the wizard (runs.imageProvider,
  // runs.videoProvider); the environment's otherwise.
  const image = imageProviderFor(run.imageProvider);
  const video = videoProviderFor(run.videoProvider);

  await db
    .update(runs)
    // Recorded now, while it is known: the run page names the model from this,
    // and the environment's default may be something else by the time anyone
    // opens the page.
    .set({ status: 'running', imageModel: image.name, videoModel: video.name, updatedAt: new Date() })
    .where(eq(runs.id, runId));

  const rows = await db.select().from(segmentsTable).where(eq(segmentsTable.runId, runId));
  rows.sort((a, b) => a.index - b.index);

  // Reference images for this run, split by what they pin down. Loaded here
  // rather than passed in because this function also runs on its own, when a
  // review_prompts run is pushed onward after a human edited the plan.
  const runRefs = run.referenceIds.length
    ? await db.select().from(references).where(inArray(references.id, run.referenceIds))
    : [];
  const productRefs = runRefs.filter((r) => r.kind === 'product').map((r) => r.url);
  const characterRefs = runRefs.filter((r) => r.kind === 'character').map((r) => r.url);

  // ── 3. Images ──────────────────────────────────────────────────────────────
  const needFrames = rows.filter((r) => !r.frameUrl);
  await setStage(runId, 'images', {
    state: 'working',
    submitted: rows.length,
    ready: rows.length - needFrames.length,
  });

  // Identity portraits first: every character shot below uses its character's
  // portrait to hold the face, instead of the previous frame (lib/queue/identity.ts).
  // Started here and awaited only by the shots with a person: a product shot draws at once.
  const portraitsReady: Promise<Map<string, string>> = needFrames.some((r) => r.characterKey)
    ? characterPortraits(run, image).catch(() => new Map<string, string>())
    : Promise.resolve(new Map<string, string>());

  let framesReady = rows.length - needFrames.length;
  let framesFailed = 0;

  /**
   * One promise per segment that settles when that segment's frame attempt is
   * over, whichever way it went.
   *
   * Continuity hands the previous frame of the same character forward as a
   * reference. Frames are generated IMAGE_CONCURRENCY at a time, so without
   * this a segment routinely started before the frame it chains off existed —
   * it read an empty frameUrl, got no reference at all, and the face drifted.
   * With eight in flight, most of the chain was silently doing nothing.
   *
   * Waiting cannot deadlock: pMap starts items in order and a continuity ref
   * always points backwards, so the awaited segment has already been started.
   */
  const frameDone = new Map<string, Promise<void>>();
  const release = new Map<string, () => void>();
  for (const r of needFrames) {
    frameDone.set(r.key, new Promise<void>((res) => release.set(r.key, res)));
  }

  // Every path out of the loop body reports progress, including the pack shot
  // that returns early — otherwise the stage sits at 8/9 with nothing left to do.
  const tickImages = () =>
    setStage(runId, 'images', {
      state: 'working',
      submitted: rows.length,
      ready: framesReady,
      failed: framesFailed,
    });

  await pMap(needFrames, image instanceof OpenAIImageProvider ? OPENAI_IMAGE_CONCURRENCY : IMAGE_CONCURRENCY, async (seg) => {
    try {
      // The pack shot is not generated. Image models cannot write text, so a
      // generated label is always gibberish — the one thing a viewer checks
      // against the shelf. The brand's own photograph is used as the frame, and
      // the clip is built from it locally in the Videos stage.
      if (seg.productHero && productRefs[0]) {
        seg.frameUrl = productRefs[0];
        seg.mediaSource = 'reference';
        await db
          .update(segmentsTable)
          .set({
            frameUrl: productRefs[0],
            mediaSource: 'reference',
            state: 'frame_ready',
            updatedAt: new Date(),
          })
          .where(eq(segmentsTable.id, seg.id));
        framesReady++;
        await tickImages();
        return;
      }

      // The portrait holds the face. Only without one does the shot chain off
      // the previous frame of the character — and so have to wait for it.
      const portrait = seg.characterKey ? (await portraitsReady).get(seg.characterKey) : undefined;
      if (seg.continuityRef && !portrait) await frameDone.get(seg.continuityRef);
      const ref = seg.continuityRef && !portrait ? rows.find((r) => r.key === seg.continuityRef) : null;
      // The same place as an earlier shot: wait for its frame, then hand it on
      // as the set. Points backwards too, so it cannot deadlock either.
      // Only an earlier shot is waited for: a set picked by hand on the run page can point forward.
      const parentSet = seg.setRef ? rows.find((r) => r.key === seg.setRef) : undefined;
      // Up the chain to the first shot of that place (4 on 2, 2 on 1: 4 takes 1), so every shot
      // of one place waits for one frame — two waves at most instead of one per link. Its own
      // set when the first one has no frame (it failed).
      let setRow = parentSet;
      for (let hops = 0; setRow?.setRef && hops < 10; hops++) {
        const up = rows.find((r) => r.key === setRow!.setRef);
        if (!up || up.index >= setRow.index) break;
        setRow = up;
      }
      if (setRow && setRow.index < seg.index) await frameDone.get(setRow.key);
      if (setRow && !setRow.frameUrl && parentSet && parentSet !== setRow) {
        if (parentSet.index < seg.index) await frameDone.get(parentSet.key);
        setRow = parentSet;
      }
      const setFrame = setRow?.frameUrl ?? null;
      await markWorking(seg.id, 'frame_working');

      // A copied reference shot (Social): its own frames and photos, no style —
      // and the frame of the shot filmed in the same place, so the backdrop matches it.
      if (seg.sceneUrl) {
        const drawn = await drawReplicaFrames({
          shot: { ...seg, sceneUrl: seg.sceneUrl, talentUrl: portrait ?? null, setUrls: setFrame && !setFrame.startsWith('mock://') ? [setFrame] : [], pullOut: await pullOutScale(seg).catch(() => null) },
          image: replicaImageProviderFor(run.imageProvider),
          aspectRatio: run.aspectRatio,
          // The shots that take this one as their set need only its start frame: let them go now,
          // not after the end frame and the check (a wave of ~1.5 minutes less each).
          onStart: (url) => {
            seg.frameUrl = url;
            release.get(seg.key)?.();
          },
        });
        seg.frameUrl = drawn.frameUrl;
        seg.endFrameUrl = drawn.endFrameUrl;
        // Checked against the reference frame and the photos; it only reports,
        // for the frame review (lib/social/clipQc.ts).
        const frameQc = await checkFrames({
          shot: { runId: seg.runId, index: seg.index },
          frameUrl: drawn.frameUrl,
          sceneUrl: seg.sceneUrl,
          endFrameUrl: drawn.endFrameUrl,
          sceneEndUrl: seg.sceneEndUrl,
          photos: seg.refUrls ?? [],
          instruction: seg.frameSubject || seg.framePrompt,
          endInstruction: seg.endFramePrompt,
          motion: seg.animationSubject || seg.animationPrompt,
          talentUrl: portrait ?? null,
          setUrls: setFrame && !setFrame.startsWith('mock://') ? [setFrame] : [],
        });
        await db
          .update(segmentsTable)
          .set({ ...drawn, frameQc, state: 'frame_ready', updatedAt: new Date() })
          .where(eq(segmentsTable.id, seg.id));
        framesReady++;
        await tickImages();
        return;
      }

      // Order matters: the vendor takes at most three references, and the
      // earlier ones dominate. The real product comes first on the shots that
      // show it — a made-up bottle is the one mistake the viewer will notice —
      // then the previous frame of this character, which is what keeps a face
      // consistent across the ad.
      //
      // If the referenced frame failed there is nothing to hand forward; this
      // shot is drawn from its prompt alone rather than blocking on it.
      const refs = [
        // A shot's own references (Social picks the right photos per shot)
        // win over the run's product library.
        ...(seg.refUrls?.length
          ? seg.refUrls.map((url) => ({ url, role: 'product' as const }))
          : seg.productInShot
            ? productRefs.map((url) => ({ url, role: 'product' as const }))
            : []),
        // After the product, before the person: a different table is the
        // mistake a viewer sees at the cut.
        ...(setFrame ? [{ url: setFrame, role: 'set' as const }] : []),
        ...(seg.characterKey ? characterRefs.map((url) => ({ url, role: 'character' as const })) : []),
        ...(portrait ? [{ url: portrait, role: 'character' as const }] : []),
        ...(ref?.frameUrl ? [{ url: ref.frameUrl, role: 'continuity' as const }] : []),
      ].slice(0, 3);
      const referenceUrls = refs.map((r) => r.url);

      const generated = await image.generate({
        prompt: withReferenceGuide(seg.framePrompt, refs.map((r) => r.role)),
        negative: getStyle(seg.styleId)?.negative,
        aspectRatio: run.aspectRatio,
        referenceUrls,
      });
      // A result that arrives after a stop is dropped, not saved.
      throwIfCancelled();
      // Vendor URLs are downloaded onto our own disk. ffmpeg cannot read
      // https, and the vendor's copy expires — keeping their URL exports black
      // frames today and loses the run's media tomorrow.
      const imageUrl = await removeLetterbox(await persistRemote(generated.imageUrl, 'jpg'));
      // The start frame is what later shots chain off: they go now, not after the end frame and the check.
      seg.frameUrl = imageUrl;
      release.get(seg.key)?.();

      let endFrameUrl: string | null = null;
      if (seg.needsEndFrame) {
        const end = await image.generate({
          prompt: `${seg.framePrompt}. Final composition of the shot.`,
          negative: getStyle(seg.styleId)?.negative,
          aspectRatio: run.aspectRatio,
          referenceUrls: [imageUrl],
        });
        // A result that arrives after a stop is dropped, not saved.
        throwIfCancelled();
        endFrameUrl = await removeLetterbox(await persistRemote(end.imageUrl, 'jpg'));
      }
      // Keep the in-memory row current so later segments can chain off it.
      seg.frameUrl = imageUrl;
      seg.endFrameUrl = endFrameUrl;
      // Checked for the frame review, reports only: a Social shot planned from
      // the reference against its moment of the reference video; a script-ad
      // shot against its prompt, the product photos and its character.
      const frameQc = seg.fitToShot
        ? await checkShotFrames(seg, { frameUrl: imageUrl, endFrameUrl }).catch(() => null)
        : await checkAdShotFrames(seg, { frameUrl: imageUrl, endFrameUrl }).catch(() => null);
      await db
        .update(segmentsTable)
        .set({ frameUrl: imageUrl, endFrameUrl, frameQc, state: 'frame_ready', updatedAt: new Date() })
        .where(eq(segmentsTable.id, seg.id));
      framesReady++;
    } catch (err) {
      // Stopped by the user: not a failure. The shot goes back to waiting for
      // its frame; the run is marked cancelled after this stage.
      if (isCancelled(err)) {
        // The start frame may already be in memory for the shots after it; only a saved frame counts.
        const [saved] = await db.select({ frameUrl: segmentsTable.frameUrl }).from(segmentsTable).where(eq(segmentsTable.id, seg.id));
        await db
          .update(segmentsTable)
          .set({ state: saved?.frameUrl ? 'frame_ready' : 'planned', updatedAt: new Date() })
          .where(eq(segmentsTable.id, seg.id));
        return;
      }
      // A failed frame does NOT fail the run — the same rule as a failed clip,
      // for the same reason: the audio bed is intact, so the timeline is valid
      // with a hole in it, and fixing one shot in the editor costs one shot.
      //
      // The old rule threw away the whole run here and refunded all of it —
      // after every other frame, the voiceover and the plan had already been
      // paid for at the vendor. The user lost nothing; the operator lost all
      // of it, and the user then had to pay for voiceover and planning again.
      framesFailed++;
      // A start frame handed on early (the end frame failed) is not this shot's frame: no clip is made from it.
      seg.frameUrl = null;
      seg.endFrameUrl = null;
      await db
        .update(segmentsTable)
        .set({
          state: 'needs_review',
          qualityFlags: ['frame_failed'],
          error: err instanceof Error ? err.message : String(err),
          errorCode: classifyVendorError(err instanceof Error ? err.message : String(err)).code,
          updatedAt: new Date(),
        })
        .where(eq(segmentsTable.id, seg.id));
    } finally {
      release.get(seg.key)?.();
    }
    await tickImages();
  });

  await setStage(runId, 'images', {
    // Some frames missing is a normal outcome, reported as a count. NO frames at
    // all is a different thing — a dead key or a vendor outage, not bad luck on
    // a shot — and there is nothing to edit, so that alone still fails the run.
    state: framesReady === 0 ? 'failed' : 'ready',
    submitted: rows.length,
    ready: framesReady,
    failed: framesFailed,
  });
  if (framesReady === 0) {
    throw new Error(`every starter frame failed (${framesFailed} of ${rows.length})`);
  }
  await assertNotCancelled(runId);

  // Before any clip: rate each copied shot's risk of coming out still, and
  // rewrite the motion of shots the reference moves by its product (a loose
  // dress swinging) — free, and shown at the frame review (lib/social/motionRisk.ts).
  if (readAutoFixSettings().motionPlan && rows.some((r) => (r.sceneUrl || r.fitToShot) && !r.videoUrl)) {
    const risk = await assessMotion(runId, { apply: true }).catch(() => null);
    for (const r of risk?.shots ?? []) {
      const [fresh] = await db.select().from(segmentsTable).where(eq(segmentsTable.id, r.segmentId));
      const row = rows.find((x) => x.id === r.segmentId);
      if (fresh && row) Object.assign(row, { animationSubject: fresh.animationSubject, animationPrompt: fresh.animationPrompt, post: fresh.post });
    }
  }

  // The review checkpoint. Nothing is settled here: the run is not over, and
  // the hold stays in place until the videos are made or the run is stopped.
  if (opts?.haltAfterImages) {
    await db
      .update(runs)
      .set({ status: 'awaiting_frame_review', updatedAt: new Date() })
      .where(eq(runs.id, runId));
    await notifyRun('frames-ready', runId, framesFailed ? `${framesFailed} of ${rows.length} frames failed` : null);
    return;
  }

  // ── 4. Videos ──────────────────────────────────────────────────────────────
  // A segment whose frame failed has nothing to animate. It stays in
  // needs_review from the Images stage and is fixed in the editor, where
  // regenerating it makes the frame and the clip together.
  const needVideo = rows.filter((r) => !r.videoUrl && r.frameUrl);
  let videosReady = rows.filter((r) => r.videoUrl).length;
  let videoFailed = 0;
  await setStage(runId, 'videos', {
    state: 'working',
    submitted: rows.length,
    ready: videosReady,
  });
  let reference: Promise<{ url: string; sameTimeline: boolean } | null> | null = null;
  // The reference video once per run; each shot is compared with its own stretch of it (shotWindow).
  const qcReference = (s: { startS: number; endS: number; refStartS: number | null; refEndS: number | null }) =>
    (reference ??= runReference(runId).catch(() => null)).then((r) => {
      const w = r ? shotWindow(s, r.sameTimeline) : null;
      return r && w ? { url: r.url, startS: w.startS } : null;
    });

  // Settings › Pacing › At the same time (lib/accounts/atOnce.ts; VIDEO_CONCURRENCY in the environment).
  await pMap(needVideo, atOnce('runVideos'), async (seg) => {
    try {
      // The pack shot: the photograph IS the shot, so the clip is a slow push
      // across it, rendered here with ffmpeg. No vendor call, nothing redrawn,
      // and the label reads exactly as it does on the shelf.
      if (seg.mediaSource === 'reference') {
        const photo = localPath(seg.frameUrl!);
        if (!photo) throw new Error(`product photo is not a local file: ${seg.frameUrl}`);
        const move = (seg.photoMove ?? 'push-in') as PhotoMove;
        const mp4 = await makeKenBurnsClip({
          imagePath: photo,
          seconds: seg.genLength,
          aspectRatio: run.aspectRatio,
          move,
        });
        const saved = await save({
          data: mp4,
          ext: 'mp4',
          // Versioned: storage reuses any file whose key matches, so without
          // this a fix to how the clip is built would keep serving the old one.
          key: `kenburns:${KENBURNS_VERSION}:${seg.frameUrl}:${seg.genLength}:${run.aspectRatio}:${move}`,
        });
        await db
          .update(segmentsTable)
          .set({
            videoUrl: saved.url,
            generatedSeconds: seg.genLength,
            state: 'video_ready',
            error: null,
            updatedAt: new Date(),
          })
          .where(eq(segmentsTable.id, seg.id));
        videosReady++;
        await setStage(runId, 'videos', {
          state: 'working',
          submitted: rows.length,
          ready: videosReady,
          failed: videoFailed,
        });
        return;
      }

      await markWorking(seg.id, 'video_working');
      const copied = Boolean(seg.sceneUrl || seg.fitToShot);
      const make = async () => {
        // A still shot of the reference (post.still): our frame with its measured zoom and pan, no vendor call.
        if (copied && seg.post?.still) {
          return { videoUrl: await stillShotClip(seg.frameUrl!, seg.endS - seg.startS, run.aspectRatio, seg.post), rawVideoUrl: null, durationS: seg.endS - seg.startS };
        }
        const produced = await video.generate({
          startFrameUrl: seg.frameUrl!,
          // An end frame drawn only to check the shot is not sent (segments.endFrameToVideo).
          endFrameUrl: seg.endFrameToVideo ? seg.endFrameUrl : null,
          prompt: seg.animationPrompt,
          lengthS: seg.genLength as GenLength,
          aspectRatio: run.aspectRatio,
          // A copied shot moves as the reference does, camera included.
          cameraFixed: copied ? Boolean(seg.cameraFixed) : getStyle(seg.styleId)?.camera === 'locked',
          avoidNames: copied ? await avoidNamesFor(runId).catch(() => []) : [],
        });
        // A result that arrives after a stop is dropped, not saved.
        throwIfCancelled();
        const fetched = await persistRemote(produced.videoUrl, 'mp4');
        // The vendor's clip is kept: a clip edit is cut from it again (lib/queue/editorOps.ts editClip).
        const camera = seg.post?.handheld ? await qcReference(seg).then((r) => (r && localPath(r.url) ? { referenceFile: localPath(r.url)!, referenceStartS: r.startS } : null)) : null;
        return { videoUrl: copied ? await fitClipToShot(fetched, seg.endS - seg.startS, seg.post, camera) : fetched, rawVideoUrl: fetched, durationS: produced.durationS };
      };
      const clip = await make();
      // A copied (Social) shot is checked against its frame and the reference
      // (lib/social/clipQc.ts). It only reports: the user decides on a new clip.
      // A script-ad shot is checked against its own frame and motion.
      const qc = await checkClip({
        shot: { runId: seg.runId, index: seg.index },
        clipUrl: clip.videoUrl,
        startS: seg.startS,
        endS: seg.endS,
        frameUrl: seg.frameUrl!,
        endFrameUrl: seg.endFrameUrl,
        photos: copied ? (seg.refUrls ?? []) : (await adRefsFor(seg).catch(() => [])).filter((r) => r.role === 'product').map((r) => r.url),
        motion: seg.animationSubject || seg.animationPrompt,
        cameraFixed: Boolean(seg.cameraFixed),
        post: seg.post,
        person: seg.shotType === 'character',
        ...(copied ? await qcReference(seg).then((r) => ({ referenceUrl: r?.url ?? null, referenceStartS: r?.startS ?? null })) : { referenceUrl: null }),
        ad: copied ? null : { styleId: seg.styleId },
      });
      const made = { ...clip, qc };
      await db
        .update(segmentsTable)
        .set({
          videoUrl: made.videoUrl,
          rawVideoUrl: made.rawVideoUrl,
          videoHistory: withClipHistory(seg, 'new clip'),
          // What the vendor produced, not what we asked for — this is the
          // number we are billed on.
          generatedSeconds: made.durationS,
          state: 'video_ready',
          attempts: seg.attempts + 1,
          qc: made.qc,
          qualityFlags: made.qc ? qcFlags(made.qc) : [],
          error: null,
          updatedAt: new Date(),
        })
        .where(eq(segmentsTable.id, seg.id));
      videosReady++;
    } catch (err) {
      // Stopped by the user: the shot keeps its frame and waits for a clip.
      if (isCancelled(err)) {
        await db
          .update(segmentsTable)
          .set({ state: 'frame_ready', updatedAt: new Date() })
          .where(eq(segmentsTable.id, seg.id));
        return;
      }
      // A failed clip does NOT fail the run. The whole design premise is that
      // clips are independent B-roll over a fixed audio bed, so the timeline is
      // still valid with a hole in it — and the user fixes it in the editor for
      // the price of one clip instead of one run.
      videoFailed++;
      await db
        .update(segmentsTable)
        .set({
          state: 'needs_review',
          attempts: seg.attempts + 1,
          qualityFlags: ['generation_failed'],
          error: err instanceof Error ? err.message : String(err),
          errorCode: classifyVendorError(err instanceof Error ? err.message : String(err)).code,
          updatedAt: new Date(),
        })
        .where(eq(segmentsTable.id, seg.id));
    }
    await setStage(runId, 'videos', {
      state: 'working',
      submitted: rows.length,
      ready: videosReady,
      failed: videoFailed,
    });
  });

  await setStage(runId, 'videos', {
    state: 'ready',
    submitted: rows.length,
    ready: videosReady,
    failed: videoFailed,
  });
  await assertNotCancelled(runId);

  // ── 5. Building Editor ─────────────────────────────────────────────────────
  await setStage(runId, 'building_editor', { state: 'working' });
  const existing = await db.select().from(projects).where(eq(projects.runId, runId));
  if (existing.length === 0) {
    // The music chosen in the creator plays as a bed under the voice. A clone
    // whose sound IS the music already has it in the run's audio.
    const [clone] = await db
      .select({ id: socialProjects.id, musicUrl: socialProjects.musicUrl, musicVolume: socialProjects.musicVolume, audioSource: socialProjects.audioSource, analysis: socialProjects.analysis })
      .from(socialProjects)
      .where(eq(socialProjects.runId, runId));
    const bed = clone?.musicUrl && clone.audioSource !== 'music' ? clone.musicUrl : null;
    // Not measured yet (captions chosen after the analysis, or measured in the background still): measure now.
    if (clone && !(clone.analysis && typeof clone.analysis === 'object' && 'captionLook' in clone.analysis)) {
      const look = await measureProjectCaptions(clone.id);
      clone.analysis = { ...((clone.analysis as Record<string, unknown> | null) ?? {}), captionLook: look };
    }
    await db.insert(projects).values({
      runId,
      // Captions as the reference showed its own (lib/social/captionLook.ts), else the default preset.
      captionStyle: (clone ? captionStyleForProject(clone.analysis) : CAPTION_PRESETS[0].style) as unknown as Record<string, unknown>,
      headline: null,
      musicUrl: bed,
      musicVolume: bed ? (clone?.musicVolume ?? DEFAULT_MUSIC_VOLUME) : null,
    }).onConflictDoNothing();
  }
  await setStage(runId, 'building_editor', { state: 'ready' });

  // ── 6. Opening Editor ──────────────────────────────────────────────────────
  await setStage(runId, 'opening_editor', { state: 'ready' });

  await settleIncurred(runId, 'script to ads run');

  await db
    .update(runs)
    .set({ status: 'ready', finishedAt: new Date(), updatedAt: new Date() })
    .where(eq(runs.id, runId));
  await notifyRun('clips-ready', runId, videoFailed ? `${videoFailed} clip(s) need a fix` : null);
}

/**
 * Charge a run for what the vendors actually billed for it — on success, on
 * failure, on cancellation alike. Computed from what the run left behind, so it
 * needs no bookkeeping during the run and gives the same answer however it
 * ended:
 *
 *   voiceover  billed if audio exists, per character of script sent
 *   planning   the measured cost of the call, 0 if it never ran
 *   frames     every starter and end frame that came back. A frame the vendor
 *              failed on is not billed by the vendor, so not by us either.
 *   videos     the seconds the vendor PRODUCED for each clip that came back —
 *              not the seconds asked for (vendors clamp: a 3s request to a
 *              4s-floor model is billed as 4s), and nothing for a failed clip
 *
 * Never above the quote the user confirmed: an overrun is absorbed. Whatever
 * was held beyond the charge goes back to the balance inside settle().
 */
async function settleIncurred(runId: string, reason: string): Promise<void> {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId));
  if (!run) throw new Error(`Run ${runId} not found`);
  const segs = await db.select().from(segmentsTable).where(eq(segmentsTable.runId, runId));

  // Only what a vendor actually produced. A pack shot built here from the
  // brand's own photograph has no frame to pay for and no video seconds to pay
  // for — counting it would bill the customer for our own ffmpeg.
  const bought = segs.filter((r) => r.mediaSource === 'generated');
  const delivered = bought.filter((r) => r.videoUrl);
  const actual = estimateRun(
    {
      audioSeconds: run.audioSeconds ?? 0,
      scriptChars: run.audioUrl ? run.script.length : 0,
      genLengths: delivered.map((r) => (r.generatedSeconds ?? r.genLength) as GenLength),
      endFrameCount: bought.filter((r) => r.endFrameUrl).length,
      frameOnlyCount: bought.filter((r) => r.frameUrl && !r.videoUrl).length,
      plannerUsd: run.plannerUsd ?? 0,
    },
    currentPriceSheet(run),
  );
  const quoted = Math.abs(run.estimate?.total ?? actual.total);
  const { charge } = settleRun({ quoted, actual });
  // What it really cost, kept whether billing is on or not: the run page shows it next to the estimate.
  await db.update(runs).set({ actualUsd: actual.total }).where(eq(runs.id, runId));
  await credits.settle({ brandId: run.brandId, runId, actualAmount: charge, reason });
}
