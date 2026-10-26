/**
 * Stopping work that is already at a vendor: a run, an editor regeneration
 * that is running, and one still queued. Mock providers, plus a slow video
 * provider that behaves like a vendor still working on a clip. Costs nothing.
 * Run: npm run e2e:cancel
 */
import { and, asc, eq } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { jobs, runs, segments } from '../lib/db/schema';
import * as credits from '../lib/db/credits';
import { testBrand } from './_harness';
import { quoteRun } from '../lib/domain/quote';
import { executeRun, resumeRun } from '../lib/queue/orchestrator';
import { cancelSegmentJobs, enqueueRegenerate, runJob } from '../lib/queue/editorOps';
import { providers, __setProviders, type VideoProvider, type VideoRequest, type VideoResult } from '../lib/providers';
import { activeSignal, throwIfCancelled } from '../lib/providers/cancel';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

/**
 * A vendor still working: waits `ms`. `obedient` ones stop on the cancel
 * signal (as fal, OpenAI and Grok do); a stubborn one ignores it and answers
 * late — the caller must then drop the answer.
 */
class SlowVideo implements VideoProvider {
  readonly name = 'slow-video';
  readonly supportedLengths = [4, 5, 8] as const;
  calls = 0;
  sawStopAfterMs: number | null = null;
  constructor(private ms: number, private obedient: boolean, private real: VideoProvider) {}
  async generate(req: VideoRequest): Promise<VideoResult> {
    this.calls++;
    const t0 = Date.now();
    while (Date.now() - t0 < this.ms) {
      if (activeSignal()?.aborted && this.sawStopAfterMs === null) this.sawStopAfterMs = Date.now() - t0;
      if (this.obedient) throwIfCancelled();
      await new Promise((r) => setTimeout(r, 50));
    }
    return this.real.generate(req);
  }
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
      name: `cancel ${new Date().toISOString().slice(11, 19)}`,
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
  await credits.hold({ brandId: brand.id, amount: quote.hold, runId: run.id, reason: 'e2e-cancel' });
  await executeRun(run.id);
  const segs = await db.select().from(segments).where(eq(segments.runId, run.id)).orderBy(asc(segments.index));
  const target = segs.find((s) => s.videoUrl && s.frameUrl && s.mediaSource === 'generated');
  if (!target) throw new Error('the run made no clip to regenerate');
  const base = providers();

  // ── 1. A regeneration still queued never starts ─────────────────────────
  console.log('\n── queued regeneration ──');
  const before = await credits.balance(brand.id);
  const queued = await enqueueRegenerate({ segmentId: target.id, mode: 'video_only' });
  const slowQ = new SlowVideo(5000, true, base.video);
  __setProviders({ ...base, video: slowQ });
  const stoppedQ = await cancelSegmentJobs(target.id);
  await runJob(queued.jobId); // the worker picks it up after the stop
  const [jq] = await db.select().from(jobs).where(eq(jobs.id, queued.jobId));
  const [sq] = await db.select().from(segments).where(eq(segments.id, target.id));
  check('a queued job is stopped', stoppedQ === 1 && jq.status === 'cancelled', jq.status);
  check('it never reaches the vendor', slowQ.calls === 0);
  check('the shot keeps its clip', sq.state === 'video_ready' && sq.videoUrl === target.videoUrl, sq.state);
  check('its credits come back', Math.abs((await credits.balance(brand.id)) - before) <= 0.0101, `${before} -> ${await credits.balance(brand.id)}`);

  // ── 2. A regeneration running at the vendor stops within seconds ────────
  console.log('\n── running regeneration ──');
  const slow = new SlowVideo(15000, true, base.video);
  __setProviders({ ...base, video: slow });
  const running = await enqueueRegenerate({ segmentId: target.id, mode: 'video_only' });
  const t0 = Date.now();
  const done = runJob(running.jobId);
  await new Promise((r) => setTimeout(r, 600));
  await cancelSegmentJobs(target.id);
  await done;
  const took = Date.now() - t0;
  const [jr] = await db.select().from(jobs).where(eq(jobs.id, running.jobId));
  const [sr] = await db.select().from(segments).where(eq(segments.id, target.id));
  check('the vendor call sees the stop and ends early', slow.sawStopAfterMs !== null && took < 6000, `${took}ms`);
  check('the job stays cancelled, not failed', jr.status === 'cancelled', jr.status);
  check('the shot keeps its old clip', sr.state === 'video_ready' && sr.videoUrl === target.videoUrl, sr.state);

  // ── 3. A late answer from a vendor that ignores the stop is dropped ─────
  console.log('\n── late answer ──');
  const stubborn = new SlowVideo(3500, false, base.video);
  __setProviders({ ...base, video: stubborn });
  const late = await enqueueRegenerate({ segmentId: target.id, mode: 'video_only' });
  const lateDone = runJob(late.jobId);
  await new Promise((r) => setTimeout(r, 600));
  await cancelSegmentJobs(target.id);
  await lateDone;
  const [sl] = await db.select().from(segments).where(eq(segments.id, target.id));
  check('a clip that arrives after the stop is not saved', sl.videoUrl === target.videoUrl && sl.state === 'video_ready', sl.state);

  // ── 4. Stopping a run reaches the clip being made ───────────────────────
  console.log('\n── run ──');
  await db.update(segments).set({ videoUrl: null, state: 'frame_ready' }).where(eq(segments.id, target.id));
  await db.update(runs).set({ status: 'approved' }).where(eq(runs.id, run.id));
  const slowRun = new SlowVideo(15000, true, base.video);
  __setProviders({ ...base, video: slowRun });
  const tr = Date.now();
  const resumed = resumeRun(run.id);
  await new Promise((r) => setTimeout(r, 600));
  await db.update(runs).set({ status: 'cancelled' }).where(eq(runs.id, run.id));
  await resumed;
  const [rr] = await db.select().from(runs).where(eq(runs.id, run.id));
  const [s4] = await db.select().from(segments).where(and(eq(segments.runId, run.id), eq(segments.id, target.id)));
  check('the run stops within seconds', Date.now() - tr < 6000 && slowRun.sawStopAfterMs !== null, `${Date.now() - tr}ms`);
  check('the run is cancelled, not failed', rr.status === 'cancelled', rr.status);
  check('the shot waits for its clip again, not marked failed', s4.state === 'frame_ready' && !s4.videoUrl, s4.state);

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
