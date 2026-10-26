/**
 * End-to-end exercise of the editor path: enqueue -> worker -> settle.
 * Run: npm run e2e:editor
 *
 * Covers the parts that only exist because generation is now asynchronous —
 * the job queue, the charge-on-enqueue rule, and the refund rule for a job that
 * dies before it ever reaches a vendor.
 */
import { currentPriceSheet } from '../lib/domain/priceSheet';
import { asc, desc, eq } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { runs, segments, clipAssets, jobs, creditLedger } from '../lib/db/schema';
import { testBrand } from './_harness';
import * as credits from '../lib/db/credits';
import {
  enqueueRegenerate,
  enqueueCreateClip,
  replaceSegmentVideo,
  runJob,
} from '../lib/queue/editorOps';
import { providers, __setProviders } from '../lib/providers';
import { estimateRegen, estimateNewClip } from '../lib/domain/pricing';
import { quoteRun } from '../lib/domain/quote';
import { executeRun } from '../lib/queue/orchestrator';
import type { GenLength } from '../lib/domain/types';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

async function main() {
  // This suite asserts on the ledger, so it charges for its own run regardless
  // of the app default (off — see lib/domain/billing.ts).
  process.env.BILLING = 'on';
  process.env.PLANNER ??= 'mock';
  // Pinned explicitly, not via MEDIA_PROVIDERS: pick() reads the per-service
  // var FIRST, so a TTS_PROVIDER=elevenlabs in .env.local silently made this
  // test call the real API and spend real credits.
  process.env.MEDIA_PROVIDERS = 'mock';
  process.env.TTS_PROVIDER = 'mock';
  process.env.IMAGE_PROVIDER = 'mock';
  process.env.VIDEO_PROVIDER = 'mock';

  const brand = await testBrand();

  // This suite makes its own run rather than adopting the newest finished one.
  // Adopting coupled it to whichever suite ran last: e2e:frames leaves shots
  // with no starter frame, e2e:refs leaves a pack shot built from a photo, and
  // both change what regenerating the FIRST segment costs — so the charge
  // assertions passed or failed depending on test order.
  delete process.env.MOCK_IMAGE_FAIL_RATE;
  const SCRIPT =
    'How does a 47 year old mum of three have more energy at 4pm than her daughter? ' +
    'It is not coffee. She quit two years ago. ' +
    'Inside every cell there is a tiny engine that turns food into usable energy. ' +
    'Tap below and try it for thirty days.';
  const quote = quoteRun({ script: SCRIPT, speed: 1.1 });
  const [run] = await db
    .insert(runs)
    .values({
      brandId: brand.id,
      name: `editor ${new Date().toISOString().slice(11, 19)}`,
      script: SCRIPT,
      characterStyleId: 'classic-editorial',
      explainerOverride: 'auto',
      voiceId: 'house-f1',
      speed: 1.1,
      aspectRatio: '9:16',
      mode: 'full_auto',
      status: 'queued',
      estimate: quote.estimate,
    })
    .returning();
  await credits.hold({ brandId: brand.id, amount: quote.hold, runId: run.id, reason: 'e2e-editor' });
  await executeRun(run.id);

  const segs = await db
    .select()
    .from(segments)
    .where(eq(segments.runId, run.id))
    .orderBy(asc(segments.index));

  // A shot the vendor actually made: one with no frame would be upgraded to
  // frame+video at enqueue, and a pack shot is not generated at all.
  const target = segs.find((r) => r.frameUrl && r.mediaSource === 'generated');
  if (!target) throw new Error('run produced no generated shot to regenerate');
  console.log(`\nrun "${run.name}" · ${segs.length} segments · target ${target.key}\n`);

  // ── 1. Regenerate is enqueued, not executed in the caller ────────────────
  const before = await credits.balance(brand.id);
  const expected = estimateRegen('video_only', target.genLength as GenLength, currentPriceSheet());
  const { jobId, credits: charged } = await enqueueRegenerate({
    segmentId: target.id,
    mode: 'video_only',
  });

  check('enqueue charges the single-op rate', charged === expected, `${charged} vs ${expected}`);
  check(
    'credits are taken at enqueue, before any generation',
    // balance() rounds to the cent, before and after: a charge of 3.402 can be
    // a cent off either way, never within 0.001.
    Math.abs((await credits.balance(brand.id)) - (before - charged)) <= 0.0101,
    `${await credits.balance(brand.id)} vs ${before} - ${charged}`,
  );

  const [queued] = await db.select().from(segments).where(eq(segments.id, target.id));
  check('segment flips to queued immediately', queued.state === 'queued', queued.state);

  const [jobRow] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  check('a job row exists in queued state', jobRow?.status === 'queued', jobRow?.status ?? 'none');
  check('nothing was generated yet', jobRow.vendorCalls === 0);

  // ── 2. The worker half ───────────────────────────────────────────────────
  await runJob(jobId);
  const [done] = await db.select().from(segments).where(eq(segments.id, target.id));
  const [jobDone] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  check('job completes', jobDone.status === 'done', jobDone.error ?? '');
  check('segment ends ready', done.state === 'video_ready', done.state);
  check('attempt counter advanced', done.attempts === target.attempts + 1);
  check('vendor was actually called', jobDone.vendorCalls > 0, `${jobDone.vendorCalls} calls`);
  check(
    'video_only kept the existing starter frame',
    done.frameUrl === target.frameUrl,
    'frame unchanged',
  );
  check('timing was not touched', done.startS === target.startS && done.endS === target.endS);

  // ── 3. New clip, then replace ────────────────────────────────────────────
  //
  // The mock video provider fails ~1 clip in 12, deterministically by prompt —
  // the same rate the real thing does. So this loops until one succeeds, and
  // asserts the failure path properly on the way: a clip that dies AFTER the
  // vendor ran is not refunded, because the vendor billed us.
  const clipCost = estimateNewClip(5, currentPriceSheet(), { writePrompts: true });
  const beforeClip = await credits.balance(brand.id);
  let created: { jobId: string; assetId: string; credits: number } | null = null;
  let spentOnFailures = 0;
  let sawFailure = false;

  for (const description of [
    'macro shot of a capsule dissolving in water',
    'a spoon stirring honey in slow motion',
    'sunlight moving across a kitchen worktop',
    'a glass of water on a windowsill',
  ]) {
    const attempt = await enqueueCreateClip({
      runId: run.id,
      description,
      genLength: 5,
      styleId: 'zac-d-films',
    });
    check(`new clip charges the new-clip rate (${description.slice(0, 22)}…)`, attempt.credits === clipCost);

    const balanceBeforeRun = await credits.balance(brand.id);
    const ok = await runJob(attempt.jobId).then(
      () => true,
      () => false,
    );
    const [row] = await db.select().from(clipAssets).where(eq(clipAssets.id, attempt.assetId));
    const [jobRow2] = await db.select().from(jobs).where(eq(jobs.id, attempt.jobId));

    if (ok) {
      created = attempt;
      check('asset generated', row.state === 'ready', row.error ?? row.state);
      check('asset carries a video', Boolean(row.videoUrl));
      break;
    }

    sawFailure = true;
    spentOnFailures += attempt.credits;
    check('a failed clip is flagged, not silently dropped', row.state === 'failed', row.error ?? '');
    check('the failure happened after a vendor call', jobRow2.vendorCalls > 0);
    check(
      'no refund once the vendor has billed us',
      Math.abs((await credits.balance(brand.id)) - balanceBeforeRun) < 0.001,
    );
  }

  if (!created) throw new Error('every new-clip attempt failed — mock failure rate is wrong');
  if (!sawFailure) console.log('      (no simulated vendor failure this run — failure path untested)');
  const [asset] = await db.select().from(clipAssets).where(eq(clipAssets.id, created.assetId));

  const swapTarget = segs[1];
  const beforeReplace = await credits.balance(brand.id);
  await replaceSegmentVideo({ segmentId: swapTarget.id, assetId: created.assetId });
  const [swapped] = await db.select().from(segments).where(eq(segments.id, swapTarget.id));
  check('replace points the slot at the asset', swapped.videoUrl === asset.videoUrl);
  check('replace is free', (await credits.balance(brand.id)) === beforeReplace);
  check(
    'replace did not move the slot',
    swapped.startS === swapTarget.startS && swapped.endS === swapTarget.endS,
  );
  // Within a cent, not exactly: balance() reports to the cent, while a quote
  // can have a third decimal (0.219). The difference of two rounded balances
  // then lands on 0.21 or 0.22 depending on the balance's own fraction — so an
  // exact comparison passed or failed at random from one run to the next.
  check(
    'total spent equals every quoted operation, failures included',
    Math.abs(beforeClip - (await credits.balance(brand.id)) - (clipCost + spentOnFailures)) <= 0.0101,
    `${(beforeClip - (await credits.balance(brand.id))).toFixed(2)} spent`,
  );

  // ── 4. Refund when a job dies before reaching the vendor ─────────────────
  const beforeRefund = await credits.balance(brand.id);
  await credits.spend({
    brandId: brand.id,
    amount: 2.02,
    reason: 'e2e: doomed job',
    runId: run.id,
  });
  const [doomed] = await db
    .insert(jobs)
    .values({
      brandId: brand.id,
      runId: run.id,
      kind: 'regenerate_segment',
      // A segment id that does not exist — executeRegenerate throws on the very
      // first lookup, long before any vendor call.
      segmentId: '00000000-0000-0000-0000-000000000000',
      chargedCredits: 2.02,
      payload: { mode: 'video_only' },
    })
    .returning({ id: jobs.id });

  await runJob(doomed.id).catch(() => null);
  const [doomedRow] = await db.select().from(jobs).where(eq(jobs.id, doomed.id));
  check('doomed job is marked failed', doomedRow.status === 'failed');
  check('it never called a vendor', doomedRow.vendorCalls === 0);
  check(
    'credits are refunded when nothing was billed',
    Math.abs((await credits.balance(brand.id)) - beforeRefund) < 0.001,
    `${(await credits.balance(brand.id)).toFixed(2)} vs ${beforeRefund.toFixed(2)}`,
  );
  const refunds = await db
    .select()
    .from(creditLedger)
    .where(eq(creditLedger.brandId, brand.id))
    .orderBy(desc(creditLedger.createdAt))
    .limit(1);
  check('refund is a visible ledger entry', refunds[0]?.reason.startsWith('refund:'));

  // ── 5. Provider wiring guards ────────────────────────────────────────────
  const savedVideo = process.env.VIDEO_PROVIDER;
  const savedImage = process.env.IMAGE_PROVIDER;
  __setProviders(null);
  process.env.VIDEO_PROVIDER = 'fal';
  process.env.IMAGE_PROVIDER = 'mock';
  let guarded = false;
  try {
    providers();
  } catch (err) {
    guarded = err instanceof Error && err.message.includes('needs a real IMAGE_PROVIDER');
  }
  check('a real video vendor cannot run on mock images', guarded);

  __setProviders(null);
  process.env.VIDEO_PROVIDER = 'nonesuch';
  process.env.IMAGE_PROVIDER = 'nonesuch';
  let rejected = false;
  try {
    providers();
  } catch (err) {
    rejected = err instanceof Error && err.message.includes('Unknown');
  }
  check('an unknown provider is rejected rather than faked', rejected);

  process.env.VIDEO_PROVIDER = savedVideo ?? '';
  process.env.IMAGE_PROVIDER = savedImage ?? '';
  __setProviders(null);

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
