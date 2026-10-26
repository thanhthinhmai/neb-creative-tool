/**
 * "Continue from previous clip": a shot starts on the last frame the viewer
 * sees of the shot before it. Mock providers, costs nothing.
 * Run: npm run e2e:chain
 */
import { asc, eq } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { runs, segments } from '../lib/db/schema';
import * as credits from '../lib/db/credits';
import { testBrand } from './_harness';
import { quoteRun } from '../lib/domain/quote';
import { estimateRegen } from '../lib/domain/pricing';
import { currentPriceSheet } from '../lib/domain/priceSheet';
import { executeRun, resumeRun } from '../lib/queue/orchestrator';
import { cancelSegmentJobs, enqueueRegenerate, runJob } from '../lib/queue/editorOps';
import { providers, __setProviders, type ImageProvider, type VideoProvider, type VideoRequest } from '../lib/providers';
import { lastShownFrame } from '../lib/render/chain';
import { localPath } from '../lib/storage';
import { existsSync } from 'node:fs';
import type { GenLength } from '../lib/domain/types';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

async function main() {
  process.env.PLANNER ??= 'mock';
  process.env.MEDIA_PROVIDERS = 'mock';
  process.env.TTS_PROVIDER = 'mock';
  process.env.IMAGE_PROVIDER = 'mock';
  process.env.VIDEO_PROVIDER = 'mock';
  process.env.BILLING = 'on';
  delete process.env.MOCK_IMAGE_FAIL_RATE;

  const brand = await testBrand();
  const SCRIPT = 'Most people feel tired by three. It is not the coffee. It is what happens inside every cell. Try it for thirty days.';
  const quote = quoteRun({ script: SCRIPT, speed: 1 });
  const [run] = await db
    .insert(runs)
    .values({
      brandId: brand.id,
      name: `chain ${new Date().toISOString().slice(11, 19)}`,
      script: SCRIPT,
      characterStyleId: 'classic-editorial',
      explainerOverride: 'auto',
      voiceId: 'house-f1',
      speed: 1,
      aspectRatio: '9:16',
      mode: 'full_auto',
      status: 'queued',
      estimate: quote.estimate,
    })
    .returning();
  await credits.hold({ brandId: brand.id, amount: quote.hold, runId: run.id, reason: 'e2e-chain' });
  await executeRun(run.id);
  const segs = await db.select().from(segments).where(eq(segments.runId, run.id)).orderBy(asc(segments.index));
  const prev = segs[0];
  const target = segs[1];
  if (!prev?.videoUrl || !target?.videoUrl) throw new Error('the run made no clips to chain');

  // ── the frame itself ───────────────────────────────────────────────────
  const shown = prev.endS - prev.startS;
  const frame = await lastShownFrame(prev.videoUrl, shown);
  const file = localPath(frame);
  check('the last shown frame is taken locally', Boolean(file && existsSync(file)), frame);
  check('taking it twice reuses the same file', (await lastShownFrame(prev.videoUrl, shown)) === frame);

  // ── the first shot has nothing before it ───────────────────────────────
  const balance0 = await credits.balance(brand.id);
  let refused = '';
  try {
    await enqueueRegenerate({ segmentId: prev.id, mode: 'video_only', continueFromPrevious: true });
  } catch (err) {
    refused = err instanceof Error ? err.message : String(err);
  }
  check('the first shot cannot continue from anything', /no clip before/.test(refused), refused);
  check('…and nothing is charged for it', (await credits.balance(brand.id)) === balance0);

  // ── a continued shot: the video model starts from that frame ───────────
  const base = providers();
  const seen: VideoRequest[] = [];
  let imageCalls = 0;
  const video: VideoProvider = { ...base.video, name: base.video.name, supportedLengths: base.video.supportedLengths, generate: (req) => (seen.push(req), base.video.generate(req)) };
  const image: ImageProvider = { ...base.image, name: base.image.name, generate: (req) => (imageCalls++, base.image.generate(req)) };
  __setProviders({ ...base, video, image });

  const before = await credits.balance(brand.id);
  const job = await enqueueRegenerate({ segmentId: target.id, mode: 'video_only', continueFromPrevious: true });
  const price = estimateRegen('video_only', target.genLength as GenLength, currentPriceSheet(), { copied: false, needsEndFrame: target.needsEndFrame });
  check('it is priced as a video only', Math.abs(job.credits - price) < 1e-9 && Math.abs(before - (await credits.balance(brand.id)) - price) <= 0.0101, `${job.credits} vs ${price}`);
  await runJob(job.jobId);
  const [after] = await db.select().from(segments).where(eq(segments.id, target.id));
  check('the video starts from the previous clip\'s last frame', seen.at(-1)?.startFrameUrl === frame, seen.at(-1)?.startFrameUrl ?? 'no call');
  check('no frame is drawn', imageCalls === 0, `${imageCalls} image calls`);
  check('the old end frame is not used', seen.at(-1)?.endFrameUrl == null);
  check('the shot saves the frame with its new clip', after.state === 'video_ready' && after.frameUrl === frame && after.videoUrl !== target.videoUrl, after.state);

  // ── stopped: the shot keeps its frame and clip as a pair ───────────────
  const slow: VideoProvider = {
    ...video,
    generate: async (req) => {
      for (let i = 0; i < 100; i++) {
        const { throwIfCancelled } = await import('../lib/providers/cancel');
        throwIfCancelled();
        await new Promise((r) => setTimeout(r, 50));
      }
      return base.video.generate(req);
    },
  };
  __setProviders({ ...base, video: slow, image });
  const [third] = await db.select().from(segments).where(eq(segments.id, target.id));
  const stopped = await enqueueRegenerate({ segmentId: third.id, mode: 'video_only', continueFromPrevious: true });
  const done = runJob(stopped.jobId);
  await new Promise((r) => setTimeout(r, 500));
  await cancelSegmentJobs(third.id);
  await done;
  const [kept] = await db.select().from(segments).where(eq(segments.id, third.id));
  check('a stopped continue keeps the old frame and clip', kept.frameUrl === third.frameUrl && kept.videoUrl === third.videoUrl && kept.state === 'video_ready', kept.state);

  // ── same set: the pipeline hands the earlier shot's frame on ────────────
  console.log('\n── same set ──');
  const draws: { prompt: string; refs: string[]; at: number }[] = [];
  const spyImage: ImageProvider = {
    ...base.image,
    name: base.image.name,
    generate: async (req) => {
      const out = await base.image.generate(req);
      draws.push({ prompt: req.prompt, refs: req.referenceUrls ?? [], at: Date.now() });
      return out;
    },
  };
  __setProviders({ ...base, image: spyImage });
  await db.update(segments).set({ frameUrl: null, endFrameUrl: null, videoUrl: null, state: 'planned' }).where(eq(segments.runId, run.id));
  await db.update(segments).set({ setRef: prev.key }).where(eq(segments.id, target.id));
  await db.update(runs).set({ status: 'approved' }).where(eq(runs.id, run.id));
  await resumeRun(run.id, { haltAfterImages: true });
  const [setShot] = await db.select().from(segments).where(eq(segments.id, prev.id));
  const [inSet] = await db.select().from(segments).where(eq(segments.id, target.id));
  const drawn = draws.find((d) => /earlier shot of this ad in the same place/.test(d.prompt));
  check('the shot in the same place gets the earlier frame', Boolean(drawn && setShot.frameUrl && drawn.refs.includes(setShot.frameUrl)), drawn?.refs.join(', ') ?? 'not drawn with a set');
  check('…which is drawn first, even with frames in parallel', Boolean(inSet.frameUrl && setShot.frameUrl));

  // ── …and so does a redraw from the editor ───────────────────────────────
  draws.length = 0;
  const redraw = await enqueueRegenerate({ segmentId: target.id, mode: 'edit_prompts', frameOnly: true });
  await runJob(redraw.jobId);
  check('a redrawn frame keeps the same set', Boolean(draws[0]?.refs.includes(setShot.frameUrl!)), draws[0]?.refs.join(', ') ?? 'no draw');

  __setProviders(null);
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : '\nALL CHECKS PASSED');
  process.exitCode = failures ? 1 : 0;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
