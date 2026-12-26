/**
 * End-to-end exercise of Social: reference video -> shots -> plan -> run ->
 * frame review -> videos -> export. Mock providers and the mock planner, so it
 * costs nothing. Run: npm run e2e:social
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { runs, segments, socialProjects } from '../lib/db/schema';
import { testBrand } from './_harness';
import { run as ffmpeg, probeDuration } from '../lib/render/ffmpeg';
import { save, localPath } from '../lib/storage';
import { shotsFromCuts, type DetectedShot } from '../lib/social/video';
import { validateVideoLink } from '../lib/social/download';
import { analyzeProject } from '../lib/social/project';
import { createSocialRun, type StoredPlan } from '../lib/social/build';
import { claimRun } from '../lib/queue/claim';
import { resumeRun } from '../lib/queue/orchestrator';
import { renderRun } from '../lib/render/render';
import { buildAss } from '../lib/render/captions';
import { CAPTION_PRESETS, displayText, overlayParts } from '../lib/domain/captions';
import { mockImageCalls } from '../lib/providers';
import { clipLengthFor } from '../lib/social/modelFit';
import { FFMPEG } from '../lib/render/ffmpeg';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** The average colour of an image, as [r, g, b]. */
async function colourOf(url: string): Promise<number[]> {
  const { stdout } = await promisify(execFile)(
    FFMPEG,
    ['-v', 'error', '-i', localPath(url)!, '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer' },
  );
  return [...(stdout as Buffer).subarray(0, 3)];
}

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

async function fixture(dir: string, name: string, args: string[], ext: string, key: string) {
  const out = path.join(dir, name);
  await ffmpeg([...args, out]);
  return (await save({ data: await readFile(out), ext, key })).url;
}

async function main() {
  process.env.PLANNER = 'mock';
  process.env.MEDIA_PROVIDERS = 'mock';
  process.env.TTS_PROVIDER = 'mock';
  process.env.IMAGE_PROVIDER = 'mock';
  process.env.VIDEO_PROVIDER = 'mock';
  // Real files from the mocks: the copied shots' clips are retimed with ffmpeg.
  process.env.MOCK_MEDIA = 'real';
  // The first run takes the copy route; the prompt route is checked after it.
  process.env.SOCIAL_PIPELINE = 'copy';
  // The plan's own end-frame choice (the mock asks for one), not Settings' start + end on every shot.
  process.env.SOCIAL_END_FRAMES = 'auto';
  delete process.env.MOCK_IMAGE_FAIL_RATE;
  const brand = await testBrand();

  // ── Pure: cut merging ────────────────────────────────────────────────────
  console.log('\n── shot cutting ──');
  const merged = shotsFromCuts([0.1, 1.2, 1.3, 2.5], 3.6);
  check('a flicker under 0.35s joins its neighbour', merged.length === 3, JSON.stringify(merged));
  check('shots tile the video exactly', merged[0].startS === 0 && merged[merged.length - 1].endS === 3.6);

  // ── Pure: which links the downloader will touch ─────────────────────────
  const refuses = (u: string) => { try { validateVideoLink(u); return false; } catch { return true; } };
  check('a normal post link is accepted', !refuses('https://www.instagram.com/p/Dd5IDeuIMqa/'));
  check('non-links, other schemes and local/private hosts are refused',
    ['reel', 'ftp://x.com/a', 'file:///c:/x.mp4', 'http://localhost:3000/a', 'http://127.0.0.1/a', 'http://10.0.0.2/a', 'http://192.168.1.9/a'].every(refuses));

  const dir = await mkdtemp(path.join(os.tmpdir(), 'e2e-social-'));
  try {
    // A reference with four hard cuts: red, green, blue, white — 1.2s each.
    const colours = ['red', 'green', 'blue', 'white'];
    const stamp = Date.now();
    const videoUrl = await fixture(
      dir,
      'ref.mp4',
      [
        ...colours.flatMap((c) => ['-f', 'lavfi', '-i', `color=c=${c}:s=360x640:d=1.2:r=30`]),
        // The reference's own sound: a tone, so its audio can be told from silence.
        '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4.8',
        '-filter_complex', `${colours.map((_, i) => `[${i}:v]`).join('')}concat=n=4:v=1:a=0[v]`,
        '-map', '[v]', '-map', '4:a', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      ],
      'mp4',
      `e2e-social-ref|${stamp}`,
    );
    const photoA = await fixture(dir, 'a.png', ['-f', 'lavfi', '-i', 'color=c=0x2e7d32:s=800x800:d=1', '-frames:v', '1'], 'png', `e2e-social-a|${stamp}`);
    const photoB = await fixture(dir, 'b.png', ['-f', 'lavfi', '-i', 'color=c=0xf9a825:s=800x600:d=1', '-frames:v', '1'], 'png', `e2e-social-b|${stamp}`);
    const music = await fixture(dir, 'm.m4a', ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac'], 'm4a', `e2e-social-m|${stamp}`);

    // ── Analysis ───────────────────────────────────────────────────────────
    console.log('\n── analysis ──');
    const [project] = await db
      .insert(socialProjects)
      .values({
        brandId: brand.id,
        name: `social ${new Date().toISOString().slice(11, 19)}`,
        productName: 'Test jersey',
        referenceVideoUrl: videoUrl,
        durationS: 0,
        photos: [{ url: photoA }, { url: photoB }],
        musicUrl: music,
        status: 'analyzing',
      })
      .returning();
    await analyzeProject(project.id);
    const [analysed] = await db.select().from(socialProjects).where(eq(socialProjects.id, project.id));
    const plan = analysed.plan as unknown as StoredPlan;
    const detected = (analysed.analysis as { detected: DetectedShot[] }).detected;
    check('analysis finished', analysed.status === 'ready', `${analysed.status} ${analysed.error ?? ''}`);
    check('four hard cuts -> four shots', detected.length === 4, `${detected.length}`);
    check('shot timings follow the cuts', detected.every((d, i) => Math.abs(d.startS - i * 1.2) < 0.1), detected.map((d) => d.startS.toFixed(2)).join(','));
    check('every shot has a keyframe on disk', detected.every((d) => localPath(d.keyframeUrl)));
    check('every shot has its first and last frame', detected.every((d) => d.firstFrameUrl && d.lastFrameUrl && localPath(d.firstFrameUrl) && localPath(d.lastFrameUrl)));
    // Red, green, blue, white: a last frame taken a hair late is the next shot's colour.
    const lastRed = await colourOf(detected[0].lastFrameUrl!);
    const firstGreen = await colourOf(detected[1].firstFrameUrl!);
    check('the last frame is still this shot, the first frame already this shot', lastRed[0] > 180 && lastRed[1] < 60 && firstGreen[1] > 80 && firstGreen[0] < 60, `${lastRed} / ${firstGreen}`);
    check('one planned shot per reference shot', plan.shots.length === 4);
    check('photos were labelled', (analysed.photos as { view?: string }[]).every((p) => p.view));
    check('missing photos are on the checklist, with how to shoot them', plan.checklist.some((c) => c.photoIndex === null && c.tip));
    check('shots are copied from the reference by default', plan.shots.filter((s) => s.method === 'replicate').length === 2);

    // ── Edits on the plan page ─────────────────────────────────────────────
    const swap = plan.shots.find((s) => s.suggestions.length)!;
    plan.shots = plan.shots.map((s) => (s.refIndex === swap.refIndex ? { ...s, ...swap.suggestions[0] } : s));
    plan.includedExtras = [0];
    await db
      .update(socialProjects)
      .set({ plan: plan as unknown as Record<string, unknown>, audioSource: 'reference' })
      .where(eq(socialProjects.id, project.id));

    // ── Run ────────────────────────────────────────────────────────────────
    console.log('\n── run ──');
    const { runId } = await createSocialRun(project.id);
    const segs = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index));
    const [run] = await db.select().from(runs).where(eq(runs.id, runId));
    check('kept shots + the accepted extra', segs.length === 5, `${segs.length}`);
    check('the timeline is the reference timing (+1.5s extra)', Math.abs((run.audioSeconds ?? 0) - 6.3) < 0.05, `${run.audioSeconds}`);
    check('the soundtrack is exactly the timeline long', Math.abs((await probeDuration(localPath(run.audioUrl!)!)) - 6.3) < 0.15);
    const { stderr: vol } = await promisify(execFile)(FFMPEG, ['-i', localPath(run.audioUrl!)!, '-t', '4', '-af', 'volumedetect', '-f', 'null', '-']);
    check('the soundtrack is the reference video\'s own audio', /mean_volume: -[0-3]?\d\./.test(vol), /mean_volume: [^\n]+/.exec(vol)?.[0]);
    check('the text card is built locally, free', segs.filter((s) => s.mediaSource === 'reference').every((s) => s.frameUrl));
    check('generated shots carry their own product photos', segs.filter((s) => s.mediaSource === 'generated').every((s) => (s.refUrls ?? []).length >= 1));
    const copies = segs.filter((s) => s.sceneUrl);
    check('a copied shot gets the reference shot as its scene', copies.length === 3 && copies.every((s) => detected.some((d) => d.firstFrameUrl === s.sceneUrl)), `${copies.length}`);
    check('the end frame is copied only where asked', copies.filter((s) => s.sceneEndUrl && s.needsEndFrame).length === 1);
    check('a copied shot carries the main and the detail photo', copies[0].refUrls?.length === 2, JSON.stringify(copies[0].refUrls));
    // The copy route redraws the reference frame (lib/social/templateFrame.ts templateFrameInstruction), never an art style.
    check('a copied shot recreates the reference frame, with no art style in its prompt', copies.every((s) => s.framePrompt.startsWith('Image 1 is a real photograph. Recreate image 1 exactly')), copies[0]?.framePrompt.slice(0, 70));
    check('the swap was applied (shot 1, after the extra)', segs[2].sceneUrl === detected[1].firstFrameUrl, segs.map((s) => (s.sceneUrl ? 'copy' : s.mediaSource)).join(','));
    check('on-screen text keeps the reference position', segs[0].overlayStyle?.position === 'top' && segs[0].overlayStyle?.size === 'small', JSON.stringify(segs[0].overlayStyle));
    check('...at the measured line and letter height, in the social look', segs[0].overlayStyle?.y === 0.115 && segs[0].overlayStyle?.height === 0.021 && segs[0].overlayStyle?.look === 'social');
    const shot2 = segs.find((s) => s.sceneUrl === detected[2].firstFrameUrl)!;
    check('a still reference camera is held still at the model', segs[0].cameraFixed === true && shot2.cameraFixed === false, `${segs[0].cameraFixed} / ${shot2.cameraFixed}`);
    check('the motion prompt carries the reference amount and the real-pace stretch', /The movement is small and slow/.test(segs[0].animationPrompt) && /Only seconds 0\.0–1\.5 of this clip are used/.test(segs[0].animationPrompt) && /camera does not move/.test(segs[0].animationPrompt), segs[0].animationPrompt.slice(0, 260));
    check('a moving reference camera is not told to stay still', !/camera does not move/.test(shot2.animationPrompt));
    check('on-screen text is stored per shot', segs.some((s) => s.overlayText));
    check('run waits for the worker as a plan approval', run.status === 'approved_plan');

    mockImageCalls.length = 0;
    const claimed = await claimRun(runId);
    check('worker claims it as "draw frames"', claimed?.resume === 'frames');
    await resumeRun(runId, { haltAfterImages: true });
    const [halted] = await db.select().from(runs).where(eq(runs.id, runId));
    check('stops at the frame review', halted.status === 'awaiting_frame_review', halted.status);
    // Copied frames: the calls whose first image is a reference frame (3 start frames + 1 end frame).
    const isRefFrame = (u?: string) => detected.some((d) => d.firstFrameUrl === u || d.lastFrameUrl === u);
    const sceneCalls = mockImageCalls.filter((c) => isRefFrame(c.referenceUrls?.[0]));
    check('copied frames send the reference frame first, then our photos', sceneCalls.length === 4 && sceneCalls.every((c) => (c.referenceUrls ?? []).slice(1).some((u) => !isRefFrame(u))), `${sceneCalls.length} calls: ${sceneCalls.map((c) => (c.referenceUrls ?? []).length).join(',')} images each`);
    const drawn = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index));
    check('the copied end frame is drawn', drawn.filter((s) => s.sceneUrl && s.endFrameUrl).length === 1);

    await db.update(runs).set({ status: 'approved' }).where(eq(runs.id, runId));
    const resumed = await claimRun(runId);
    await resumeRun(runId);
    const [done] = await db.select().from(runs).where(eq(runs.id, runId));
    const after = await db.select().from(segments).where(eq(segments.runId, runId));
    check('approved -> videos', resumed?.resume === 'videos' && done.status === 'ready', done.status);
    check('every shot has a clip (or is flagged)', after.every((s) => s.videoUrl || s.state === 'needs_review'));
    const copied = after.filter((s) => s.sceneUrl && s.videoUrl);
    // probeDuration reads the last frame's timestamp: one frame (1/30s) short of the length.
    const lengths = await Promise.all(copied.map(async (s) => [await probeDuration(localPath(s.videoUrl!)!), s.endS - s.startS]));
    check('a copied clip is retimed to the shot, not cut short', copied.length > 0 && lengths.every(([got, want]) => Math.abs(got + 1 / 30 - want) < 0.02), lengths.map(([g, w]) => `${g.toFixed(2)}/${w.toFixed(2)}`).join(' '));

    // ── Export ─────────────────────────────────────────────────────────────
    console.log('\n── export ──');
    const out = await renderRun(runId);
    const len = await probeDuration(localPath(out.url)!);
    check('export is the timeline long', Math.abs(len - 6.3) < 0.2, `${len.toFixed(2)}s`);
    const ass = buildAss({
      style: CAPTION_PRESETS[0].style,
      words: [],
      width: 1080,
      height: 1920,
      overlays: [{ start: 0, end: 1.2, text: 'NEW DROP' }],
    });
    check('on-screen text becomes an Overlay event', /Dialogue: 2,0:00:00.00,0:00:01.20,Overlay,.*NEW DROP/.test(ass));
    // A sentence wrapped the script wraps nothing: it ran off both edges. And
    // the fonts have no emoji: dropped in the file, shown on the canvas.
    check('on-screen text wraps inside the frame', ass.includes('Overlay,,0,0,0,,{\\q0'));
    const placed = buildAss({
      style: CAPTION_PRESETS[0].style,
      words: [],
      width: 1080,
      height: 1920,
      overlays: [{ start: 0, end: 1, text: 'TOP', position: 'top', size: 'small' }],
    });
    // Top of the 9:16 safe zone (lib/domain/safeZone.ts): 12% of 1920.
    check('text copied at the top, small', /\\an8\\pos\(540,230\)\\fs\d+\}TOP/.test(placed), placed.split('\n').pop());
    const social = buildAss({
      style: CAPTION_PRESETS[0].style,
      words: [],
      width: 1080,
      height: 1920,
      overlays: [
        { start: 0, end: 1.87, text: 'Astros Día de los Muertos Jersey', position: 'top', size: 'small', y: 0.115, height: 0.021, look: 'social' },
        { start: 1.87, end: 3.47, text: 'Astros Día de los Muertos Jersey', position: 'top', size: 'small', y: 0.115, height: 0.021, look: 'social' },
      ],
    });
    const socialLines = social.split('\n').filter((l) => l.includes(',Social,'));
    check('the same caption across a cut is one event, not a fade out and in', socialLines.length === 1 && socialLines[0].startsWith('Dialogue: 2,0:00:00.00,0:00:03.47'), socialLines.join(' | '));
    check('the social caption sits on the measured line at the measured size, accents kept', /\\an5\\pos\(540,221\)\\fs58\}Astros Día de los Muertos Jersey$/.test(socialLines[0] ?? ''), socialLines[0]);
    check('emoji are removed before rendering', displayText('Día de los Muertos Jersey 💀🌼') === 'Día de los Muertos Jersey');

    // Text that changes within a shot, and the reference's measured look (lib/social/onScreenText.ts).
    const parts = overlayParts(10, 12, "I've got you → This is the book nook kit", { splits: [0.67] });
    check('text written "A → B" plays as two events, split at the measured time', parts.length === 2 && parts[0].end === 10.67 && parts[1].start === 10.67 && parts[1].end === 12, JSON.stringify(parts));
    check('the arrow itself is never shown', parts.every((p) => !p.text.includes('→')));
    const even = overlayParts(0, 3, 'A → B → C');
    check('...split evenly when nothing was measured', even.length === 3 && even[1].start === 1 && even[2].start === 2, JSON.stringify(even));
    const late = overlayParts(5, 7, 'NEW DROP', { inS: 0.5, outS: 1.6 });
    check('text that comes in late and leaves early keeps its times', late.length === 1 && late[0].start === 5.5 && Math.abs(late[0].end - 6.6) < 1e-9, JSON.stringify(late));
    const looks = buildAss({
      style: CAPTION_PRESETS[0].style,
      words: [],
      width: 1080,
      height: 1920,
      overlays: [
        { start: 0, end: 1, text: 'ON A PLATE', position: 'top', size: 'small', look: 'social', y: 0.22, height: 0.028, plate: '#FAFAFA', colour: '#0B0B0B' },
        { start: 1, end: 2, text: 'OUTLINED', position: 'top', size: 'small', look: 'social', y: 0.12, height: 0.022, colour: '#E8F514', outline: '#575906' },
      ],
    });
    check('a measured plate is drawn as a box in its colour behind the text', /SocialPlate,.*\\1c&H0B0B0B&\\3c&HFAFAFA&.*ON A PLATE/.test(looks), looks.split('\n').find((l) => l.includes('ON A PLATE')));
    check('a measured outline is drawn in its colour round the fill', /Social,.*\\1c&H14F5E8&\\3c&H065957&\\3a&H00&\\bord\d+.*OUTLINED/.test(looks), looks.split('\n').find((l) => l.includes('OUTLINED')));

    // ── Prompt route: Claude's picture prompt -> image model -> Grok ─────────
    console.log('\n── prompt route ──');
    process.env.SOCIAL_PIPELINE = 'prompt';
    // Grok's free lengths, checked as a rule: Grok itself cannot run on mock frames (lib/providers/index.ts
    // refuses a real video model with the mock image model), and this test must never reach a paid one.
    process.env.VIDEO_PROVIDER = 'grok';
    check('Grok is asked for the shot length, not 4s', clipLengthFor(1.2, 'grok') === 2 && clipLengthFor(0.8, 'grok') === 1 && clipLengthFor(15.7, 'grok') === 15, `${clipLengthFor(1.2, 'grok')}, ${clipLengthFor(0.8, 'grok')}, ${clipLengthFor(15.7, 'grok')}`);
    process.env.VIDEO_PROVIDER = 'mock';
    check('other video models keep their own lengths', clipLengthFor(1.2, 'mock') >= 3);
    const [source] = await db.select().from(socialProjects).where(eq(socialProjects.id, project.id));
    const [twin] = await db
      .insert(socialProjects)
      .values({ ...source, id: undefined, runId: null, status: 'ready', name: `${source.name} (prompt)` })
      .returning();
    const { runId: promptRunId } = await createSocialRun(twin.id);
    const pSegs = await db.select().from(segments).where(eq(segments.runId, promptRunId)).orderBy(asc(segments.index));
    const drawn0 = pSegs.filter((s) => s.fitToShot);
    const planned0 = plan.shots.find((s) => s.refIndex === 0)!;
    check('copied shots (and the accepted extra) are drawn from the written prompt, not the reference frame', drawn0.length === 4 && drawn0.every((s) => !s.sceneUrl));
    const planned1 = pSegs[0];
    check('each prompt-route shot carries its own product photos as references', drawn0.every((s) => (s.refUrls ?? []).length >= 1) && planned1.refUrls?.length === 2, JSON.stringify(drawn0.map((s) => (s.refUrls ?? []).length)));
    check('the picture prompt is used exactly as Claude wrote it', pSegs[0].framePrompt === planned0.framePrompt, pSegs[0].framePrompt.slice(0, 80));
    check('no end frame on the prompt route', drawn0.every((s) => !s.needsEndFrame));
    check('each clip asked for covers its shot', drawn0.every((s) => s.genLength >= s.endS - s.startS - 0.02), drawn0.map((s) => `${s.genLength}/${(s.endS - s.startS).toFixed(2)}`).join(','));
    check('the motion prompt keeps the reference camera', pSegs[0].cameraFixed === true && /camera does not move/.test(pSegs[0].animationPrompt));
    mockImageCalls.length = 0;
    await claimRun(promptRunId);
    await resumeRun(promptRunId, { haltAfterImages: true });
    check(
      'frames are drawn from the prompt with our product photos attached (and no reference video frame)',
      mockImageCalls.length === 4 &&
        mockImageCalls.every((c) => (c.referenceUrls ?? []).length >= 1) &&
        mockImageCalls.every((c) => (c.referenceUrls ?? []).every((u) => !detected.some((d) => d.firstFrameUrl === u || d.lastFrameUrl === u))),
      `${mockImageCalls.length} calls`,
    );
    check('the reference guide says to take only the product from the photos', mockImageCalls.every((c) => /Take only the product from these photos/.test(c.prompt)));
    await db.update(runs).set({ status: 'approved' }).where(eq(runs.id, promptRunId));
    await claimRun(promptRunId);
    await resumeRun(promptRunId);
    const pAfter = (await db.select().from(segments).where(eq(segments.runId, promptRunId))).filter((s) => s.fitToShot && s.videoUrl);
    const pLengths = await Promise.all(pAfter.map(async (s) => [await probeDuration(localPath(s.videoUrl!)!), s.endS - s.startS]));
    check('a longer clip is retimed to the 1.2s shot', pAfter.length > 0 && pLengths.every(([got, want]) => Math.abs(got + 1 / 30 - want) < 0.02), pLengths.map(([g, w]) => `${g.toFixed(2)}/${w.toFixed(2)}`).join(' '));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : '\nALL CHECKS PASSED');
  process.exitCode = failures ? 1 : 0;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
