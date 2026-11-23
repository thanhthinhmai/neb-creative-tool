/**
 * End to end: still shots of a reference (lib/social/stillShot.ts) made from
 * our frame with the measured zoom and pan instead of a video model. Mock
 * providers and the mock planner, the harness brand: costs nothing.
 *
 *   npx tsx --env-file=.env.local scripts/e2e-still-shots.ts
 *
 * The reference: a shot with things moving in it (testsrc2 — "filmed"), a
 * picture zoomed in evenly (a Ken Burns move), and a frozen picture. The run
 * is built with SOCIAL_STILL_SHOTS=on (the owner's setting is not touched).
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { jobs, runs, segments, socialProjects } from '../lib/db/schema';
import { testBrand } from './_harness';
import { run as ffmpeg, probeDuration } from '../lib/render/ffmpeg';
import { save, localPath } from '../lib/storage';
import type { DetectedShot } from '../lib/social/video';
import { analyzeProject } from '../lib/social/project';
import { createSocialRun, type StoredPlan } from '../lib/social/build';
import { claimRun } from '../lib/queue/claim';
import { resumeRun } from '../lib/queue/orchestrator';
import { editClip, enqueueRegenerate, runJob } from '../lib/queue/editorOps';
import { getSetting } from '../lib/settings/general';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

async function main() {
  process.env.PLANNER = 'mock';
  process.env.MEDIA_PROVIDERS = 'mock';
  process.env.TTS_PROVIDER = 'mock';
  process.env.IMAGE_PROVIDER = 'mock';
  process.env.VIDEO_PROVIDER = 'mock';
  process.env.MOCK_MEDIA = 'real';
  process.env.SOCIAL_PIPELINE = 'copy';
  process.env.SOCIAL_STILL_SHOTS = 'on';
  const brand = await testBrand();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'e2e-still-'));
  try {
    const stamp = Date.now();
    const ref = path.join(dir, 'ref.mp4');
    await ffmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=s=360x640:r=30:d=1.6',
      '-f', 'lavfi', '-i', 'testsrc=s=720x1280:r=1:d=1',
      '-f', 'lavfi', '-i', 'smptebars=s=360x640:r=30:d=1.4',
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=5',
      '-filter_complex',
      // Shot 2: one picture pushed in evenly, ~5% a second (zoompan at 4× for a smooth move).
      '[1:v]scale=1440:2560,zoompan=z=\'1.02*exp(0.05*on/30)\':x=\'iw/2-(iw/zoom/2)\':y=\'ih/2-(ih/zoom/2)\':d=60:s=360x640:fps=30[kb];' +
        '[0:v][kb][2:v]concat=n=3:v=1:a=0,format=yuv420p[v]',
      '-map', '[v]', '-map', '3:a', '-c:a', 'aac', '-shortest', ref,
    ]);
    const videoUrl = (await save({ data: await readFile(ref), ext: 'mp4', key: `e2e-still-ref|${stamp}` })).url;
    const photo = path.join(dir, 'p.png');
    await ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x2e7d32:s=800x800:d=1', '-frames:v', '1', photo]);
    const photoUrl = (await save({ data: await readFile(photo), ext: 'png', key: `e2e-still-p|${stamp}` })).url;

    console.log('\n── analysis ──');
    const [project] = await db
      .insert(socialProjects)
      .values({ brandId: brand.id, name: `still shots ${new Date().toISOString().slice(11, 19)}`, productName: 'Test jersey', referenceVideoUrl: videoUrl, durationS: 0, photos: [{ url: photoUrl }], status: 'analyzing' })
      .returning();
    await analyzeProject(project.id);
    const [analysed] = await db.select().from(socialProjects).where(eq(socialProjects.id, project.id));
    const detected = (analysed.analysis as { detected: DetectedShot[] }).detected;
    check('three shots', detected.length === 3, detected.map((d) => `${d.startS}-${d.endS}`).join(' '));
    check('the filmed shot is not a still', !detected[0]?.still, JSON.stringify(detected[0]?.still));
    check('the zoomed picture is a moving still, pushing in', detected[1]?.still?.kind === 'move' && detected[1].still.zoomPerS > 0.02, JSON.stringify(detected[1]?.still));
    check('the frozen picture is a hold', detected[2]?.still?.kind === 'hold', JSON.stringify(detected[2]?.still));

    // Every shot copied from the reference, as the plan page would leave it.
    const plan = analysed.plan as unknown as StoredPlan;
    plan.shots = plan.shots.map((s) => ({ ...s, method: 'replicate' }));
    plan.includedExtras = [];
    await db.update(socialProjects).set({ plan: plan as unknown as Record<string, unknown> }).where(eq(socialProjects.id, project.id));

    console.log('\n── run ──');
    const { runId } = await createSocialRun(project.id);
    const [run] = await db.select().from(runs).where(eq(runs.id, runId));
    // The models in force (the run's own, else Settings › General, else the environment): mock only.
    const image = run.imageProvider ?? getSetting('IMAGE_PROVIDER');
    const video = run.videoProvider ?? getSetting('VIDEO_PROVIDER');
    if (image !== 'mock' || video !== 'mock') {
      throw new Error(`the run would use real models (${image} / ${video}) — stopped before anything is paid for`);
    }
    let segs = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index));
    check('the filmed shot gets no still', !segs[0]?.post?.still);
    check('the still shots carry the measured move', Boolean(segs[1]?.post?.still && segs[2]?.post?.still), JSON.stringify(segs.map((s) => s.post?.still ?? null)));

    await claimRun(runId);
    await resumeRun(runId, { haltAfterImages: true });
    // The mock image model draws a flat card, and a flat card zoomed does not change: the moving
    // still gets the reference's own first frame instead, so the measured check compares like with like.
    await db.update(segments).set({ frameUrl: detected[1].firstFrameUrl! }).where(eq(segments.id, segs[1].id));
    await db.update(runs).set({ status: 'approved' }).where(eq(runs.id, runId));
    await claimRun(runId);
    await resumeRun(runId);
    const [done] = await db.select().from(runs).where(eq(runs.id, runId));
    segs = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index));
    check('the run finishes', done.status === 'ready', done.status);
    check('the filmed shot is a vendor clip', Boolean(segs[0]?.rawVideoUrl && segs[0].videoUrl));
    check('the still shots have no vendor clip, only their own', segs.slice(1).every((s) => !s.rawVideoUrl && s.videoUrl), segs.map((s) => `${s.rawVideoUrl ? 'vendor' : 'still'}:${s.videoUrl ? 'clip' : '-'}`).join(' '));
    const lens = await Promise.all(segs.slice(1).map(async (s) => [await probeDuration(localPath(s.videoUrl!)!), s.endS - s.startS]));
    check('each still is the shot long', lens.every(([got, want]) => Math.abs(got + 1 / 30 - want) < 0.05), lens.map(([g, w]) => `${g.toFixed(2)}/${w.toFixed(2)}`).join(' '));
    const m = segs[1]?.qc?.measure;
    const severe = (segs[1]?.qc?.issues ?? []).filter((i) => i.severity === 'severe');
    check('the moving still matches the reference shot in the measured check', Boolean(m) && severe.length === 0, `amount ${m?.amount}, timing ${m?.timingS}, drift ${m?.drift}; ${severe.map((i) => i.note).join('; ')}`);

    console.log('\n── editor ──');
    let refused = '';
    await editClip(segs[2].id, { fromS: 0.2 }, false).catch((e: Error) => (refused = e.message));
    check('a clip edit of a still says why it cannot', /still made from its frame/.test(refused), refused.slice(0, 90));

    // The auto-fix remakes a still as a still: no vendor call.
    const fix = await enqueueRegenerate({ segmentId: segs[1].id, mode: 'video_only', autoFix: { signal: 'camera_mismatch', attempt: 2, approach: 'same', reason: 'test', stage: 'clip' } });
    await runJob(fix.jobId);
    const [afterFix] = await db.select().from(segments).where(eq(segments.id, segs[1].id));
    const [fixJob] = await db.select().from(jobs).where(eq(jobs.id, fix.jobId));
    check('the auto-fix keeps a still a still', Boolean(afterFix.post?.still) && !afterFix.rawVideoUrl && afterFix.state === 'video_ready', `${afterFix.state} still=${Boolean(afterFix.post?.still)}`);
    check('...without reaching a vendor', fixJob.vendorCalls === 0, `${fixJob.vendorCalls} vendor calls, ${fixJob.status}`);

    // Regenerate from the editor: a real clip.
    const manual = await enqueueRegenerate({ segmentId: segs[1].id, mode: 'video_only' });
    await runJob(manual.jobId);
    const [afterManual] = await db.select().from(segments).where(eq(segments.id, segs[1].id));
    check('Regenerate in the editor makes a real clip', !afterManual.post?.still && Boolean(afterManual.rawVideoUrl) && afterManual.state === 'video_ready', `${afterManual.state} still=${Boolean(afterManual.post?.still)} raw=${Boolean(afterManual.rawVideoUrl)}`);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  console.log(`\n${failures ? `${failures} FAILED` : 'all passed'}`);
  await pool.end();
  process.exit(failures ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await pool.end().catch(() => {});
  process.exit(1);
});
