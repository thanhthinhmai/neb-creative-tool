/**
 * End-to-end exercise of the frame review: a review_prompts run stops after
 * Images, a human edits and redraws one frame, approves, and the worker makes
 * only the videos. Run: npm run e2e:review
 *
 * The thing most worth guarding is the resume: it must NOT go back through the
 * voiceover. That path re-synthesises the audio and deletes every segment, so
 * getting it wrong silently throws away the frames the reviewer just approved
 * and pays for all of them again.
 */
import { and, asc, eq } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { runs, segments, jobs } from '../lib/db/schema';
import { testBrand } from './_harness';
import * as credits from '../lib/db/credits';
import { quoteRun } from '../lib/domain/quote';
import { estimateFrameRedraw } from '../lib/domain/pricing';
import { currentPriceSheet } from '../lib/domain/priceSheet';
import { executeRun, resumeRun, discardAtReview } from '../lib/queue/orchestrator';
import { enqueueRegenerate, updateSegmentPrompts, runJob } from '../lib/queue/editorOps';
import { claimRun } from '../lib/queue/claim';
import type { RunStage, StageProgress } from '../lib/domain/types';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

const SCRIPT =
  'When did you last eat a real plate of greens? Most of us know we should. ' +
  'Salads wilt in the fridge and powders taste like lawn clippings. ' +
  'Meet a greens gummy in one little daily pack. Tap below and try it today.';

async function newReviewRun(brandId: string, name: string) {
  const quote = quoteRun({ script: SCRIPT, speed: 1.1 });
  const [run] = await db
    .insert(runs)
    .values({
      brandId,
      name,
      script: SCRIPT,
      characterStyleId: 'bold-ink-cartoon',
      explainerOverride: 'pixar-character',
      voiceId: 'house-f1',
      speed: 1.1,
      aspectRatio: '9:16',
      mode: 'review_prompts',
      status: 'queued',
      estimate: quote.estimate,
    })
    .returning();
  await credits.hold({ brandId, amount: quote.hold, runId: run.id, reason: 'e2e-review' });
  return run;
}

const segsOf = (runId: string) =>
  db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index));

async function main() {
  // Every provider pinned to the mock, per service: pick() reads the
  // per-service variable first, so .env.local's real providers would win.
  process.env.BILLING = 'on';
  process.env.PLANNER ??= 'mock';
  process.env.MEDIA_PROVIDERS = 'mock';
  process.env.TTS_PROVIDER = 'mock';
  process.env.IMAGE_PROVIDER = 'mock';
  process.env.VIDEO_PROVIDER = 'mock';
  delete process.env.MOCK_IMAGE_FAIL_RATE;

  const brand = await testBrand();
  const stamp = new Date().toISOString().slice(11, 19);

  // ── 1. It stops after Images ─────────────────────────────────────────────
  console.log('\n── stops at the frame review ──');
  const run = await newReviewRun(brand.id, `review ${stamp}`);
  const claimed = await claimRun(run.id);
  check('a new run is claimed as a fresh start', claimed?.id === run.id && claimed.resume === 'start');
  await executeRun(run.id);

  const [halted] = await db.select().from(runs).where(eq(runs.id, run.id));
  const before = await segsOf(run.id);
  check('run parks at awaiting_frame_review', halted.status === 'awaiting_frame_review', halted.status);
  check('every shot has a starter frame', before.length > 0 && before.every((s) => s.frameUrl), `${before.length} shots`);
  check('no video was made before approval', before.every((s) => !s.videoUrl));
  const videosStage = (halted.stages as Partial<Record<RunStage, StageProgress>> | null)?.videos;
  check('the Videos stage never started', !videosStage || videosStage.state === 'waiting', JSON.stringify(videosStage));
  check('nothing was settled at the checkpoint', halted.finishedAt === null);

  // ── 2. Editing a prompt is free ──────────────────────────────────────────
  console.log('\n── edit + redraw one frame ──');
  const target = before.find((s) => s.mediaSource !== 'reference')!;
  const balance0 = await credits.balance(brand.id);
  const edited = await updateSegmentPrompts({
    segmentId: target.id,
    frameSubject: 'Three small dark green bear-shaped gummies on a sunny yellow surface',
    animationSubject: 'The gummies hop once and wave',
  });
  check('the edit is stored as the subject', edited.frameSubject.startsWith('Three small dark green'));
  check('the style is re-attached to the sent prompt', edited.framePrompt.length > edited.frameSubject.length && edited.framePrompt.includes('Three small dark green'));
  check('editing a prompt costs nothing', (await credits.balance(brand.id)) === balance0);

  let refused = false;
  try {
    await updateSegmentPrompts({ segmentId: target.id, frameSubject: '   ' });
  } catch {
    refused = true;
  }
  check('an empty prompt is refused', refused);

  // ── 3. Redraw just that frame ────────────────────────────────────────────
  const { jobId, credits: charged } = await enqueueRegenerate({
    segmentId: target.id,
    mode: 'edit_prompts',
    frameOnly: true,
  });
  check(
    'a redraw is charged one still (two with an end frame)',
    charged === estimateFrameRedraw(target.needsEndFrame, currentPriceSheet()),
    `${charged}`,
  );
  let doubleRefused = false;
  try {
    await enqueueRegenerate({ segmentId: target.id, mode: 'edit_prompts', frameOnly: true });
  } catch {
    doubleRefused = true;
  }
  check('a second redraw of a busy shot is refused', doubleRefused);

  await runJob(jobId);
  const [redrawn] = await db.select().from(segments).where(eq(segments.id, target.id));
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  check('the job finished', job.status === 'done', job.status);
  check('the frame changed', redrawn.frameUrl !== target.frameUrl);
  check('it is back to frame_ready, with no video', redrawn.state === 'frame_ready' && !redrawn.videoUrl, redrawn.state);
  check(
    'the end frame follows the new start frame',
    redrawn.needsEndFrame ? redrawn.endFrameUrl !== target.endFrameUrl : redrawn.endFrameUrl === null,
  );
  const [still] = await db.select().from(runs).where(eq(runs.id, run.id));
  check('the run is still waiting for review', still.status === 'awaiting_frame_review', still.status);

  // ── 4. Approve -> resume makes only the videos ───────────────────────────
  console.log('\n── approve and resume ──');
  const approveRes = await fetch(`http://localhost:3000/api/runs/${run.id}/approve`, { method: 'POST' }).catch(() => null);
  if (approveRes) {
    check('the approve endpoint accepts it', approveRes.ok, `${approveRes.status}`);
    const again = await fetch(`http://localhost:3000/api/runs/${run.id}/approve`, { method: 'POST' });
    check('a second approve is refused', again.status === 409, `${again.status}`);
  } else {
    console.log('SKIP  approve endpoint (dev server not running) — approving directly');
    await db.update(runs).set({ status: 'approved' }).where(eq(runs.id, run.id));
  }

  const resumed = await claimRun(run.id);
  check('an approved run is claimed as a resume', resumed?.id === run.id && resumed.resume === 'videos');
  await resumeRun(run.id);

  const [finished] = await db.select().from(runs).where(eq(runs.id, run.id));
  const after = await segsOf(run.id);
  check('run finishes ready', finished.status === 'ready', `${finished.status} ${finished.error ?? ''}`);
  // The mock video provider fails ~1 clip in 12 on purpose (as real vendors
  // do), so "every shot has a video" is the wrong bar: every shot must have one
  // OR be flagged for review with the vendor's error — never silently missing.
  check(
    'every shot has a video, or is flagged for review',
    after.every((s) => s.videoUrl || (s.state === 'needs_review' && s.error)),
    `${after.filter((s) => s.videoUrl).length}/${after.length} videos`,
  );
  check('the videos were actually made', after.some((s) => s.videoUrl));
  check('the voiceover was not redone', finished.audioUrl === halted.audioUrl);
  check('no segment was recreated', after.map((s) => s.id).join() === before.map((s) => s.id).join());
  check(
    'the approved (redrawn) frame is the one animated',
    after.find((s) => s.id === target.id)?.frameUrl === redrawn.frameUrl,
  );
  check(
    'the edited motion prompt is kept',
    after.find((s) => s.id === target.id)?.animationSubject === 'The gummies hop once and wave',
  );

  // ── 5. Discarding at the review settles the hold ─────────────────────────
  console.log('\n── discard at review ──');
  const run2 = await newReviewRun(brand.id, `review-discard ${stamp}`);
  await claimRun(run2.id);
  await executeRun(run2.id);
  await discardAtReview(run2.id);
  const [gone] = await db.select().from(runs).where(eq(runs.id, run2.id));
  const vids = await db
    .select({ id: segments.id })
    .from(segments)
    .where(and(eq(segments.runId, run2.id), eq(segments.state, 'video_ready')));
  check('a discarded run is cancelled', gone.status === 'cancelled', gone.status);
  check('and closed out', gone.finishedAt !== null);
  check('no videos were made for it', vids.length === 0);

  console.log(failures ? `\n${failures} CHECK(S) FAILED` : '\nALL CHECKS PASSED');
  process.exitCode = failures ? 1 : 0;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
