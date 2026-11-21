/**
 * QC material for a Social clone run: everything needed to judge each shot
 * against the reference, as images and numbers.
 *
 *   npx tsx --env-file=.env.local .claude/skills/social-qc/scripts/qc.ts <runId> [outDir] [--shots=1,3]
 *
 * Writes into outDir (default: os tmp / qc-<run>):
 *   shotN-frames.jpg  reference frame | our frame | (reference end | our end) | product photos used
 *   shotN-clip.jpg    top row: reference shot at 6 moments; bottom row: our clip at the same moments
 *   shotN-dense.jpg   our clip at 10 fps (rows of 10), to catch a 1–2 frame glitch
 *   shotN-ref-dense.jpg the reference shot at 10 fps
 *   export-dense.jpg  the exported video at 10 fps, when there is an export
 *   report.json       per shot: timing, prompts, post edit, photos, motion of reference vs ours
 *
 * Motion (vidstabdetect): zoom %, pan x/y % of the frame, roll °, shake px,
 * zoom per quarter — whole frame. For a shot where only the product moves
 * (a hanging jersey swaying, camera still) measure regions with region.mjs.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { asc, eq } from 'drizzle-orm';
import { db, pool } from '../../../../lib/db';
import { projects, runs, segments, socialProjects } from '../../../../lib/db/schema';
import { FFMPEG } from '../../../../lib/render/ffmpeg';
import { localPath } from '../../../../lib/storage';

const exec = promisify(execFile);
const ff = (args: string[]) => exec(FFMPEG, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { maxBuffer: 64 * 1024 * 1024 });

const [runId, outArg, ...flags] = process.argv.slice(2);
if (!runId) {
  console.error('usage: qc.ts <runId> [outDir] [--shots=1,3]');
  process.exit(1);
}
const only = flags.find((f) => f.startsWith('--shots='))?.slice(8).split(',').map(Number) ?? null;
const out = outArg && !outArg.startsWith('--') ? path.resolve(outArg) : path.join(os.tmpdir(), `qc-${runId.slice(0, 8)}`);

const TW = 300; // tile width
const TH = 534; // even: pad fails when the scaled tile rounds past it
const tile = `scale=${TW}:${TH}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${TW}:${TH}:-1:-1:color=0x202020,setsar=1`;

function file(url: string | null | undefined): string | null {
  if (!url) return null;
  return localPath(url);
}

/** A frame at atS; a moment at the very end can be past the last frame, so step back until one comes out. */
async function stillAt(video: string, atS: number, to: string) {
  for (const back of [0, 0.1, 0.25, 0.5]) {
    await ff(['-ss', Math.max(0, atS - back).toFixed(3), '-i', video, '-frames:v', '1', '-q:v', '3', to]).catch(() => {});
    if (await stat(to).then((s) => s.size > 0).catch(() => false)) return;
  }
  throw new Error(`no frame at ${atS}s of ${video}`);
}

async function hstack(inputs: string[], to: string) {
  if (!inputs.length) return;
  const args = inputs.flatMap((i) => ['-i', i]);
  const chains = inputs.map((_, i) => `[${i}]${tile}[t${i}]`).join(';');
  const stack = inputs.length === 1 ? `[t0]copy` : `${inputs.map((_, i) => `[t${i}]`).join('')}hstack=${inputs.length}`;
  await ff([...args, '-filter_complex', `${chains};${stack}`, '-q:v', '3', to]);
}

async function vstack(a: string, b: string, to: string) {
  await ff(['-i', a, '-i', b, '-filter_complex', '[0][1]vstack', '-q:v', '3', to]);
}

async function dense(video: string, fromS: number, seconds: number, to: string) {
  const frames = Math.max(1, Math.round(seconds * 10));
  const rows = Math.ceil(frames / 10);
  await ff([
    '-ss', fromS.toFixed(3), '-t', seconds.toFixed(3), '-i', video,
    '-vf', `fps=10,scale=160:-2,tile=10x${rows}:padding=2:color=white`, '-frames:v', '1', '-q:v', '3', to,
  ]);
}

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/** Camera motion of a stretch of video, from vidstabdetect's local motion vectors. */
async function motion(video: string, fromS: number, seconds: number, tmp: string) {
  const W = 360, H = 640, cx = W / 2, cy = H / 2;
  const trf = path.join(tmp, `m${Math.random().toString(36).slice(2)}.trf`);
  // vidstabdetect's result= wants a plain path: run from the folder with a bare name.
  await exec(FFMPEG, ['-v', 'error', '-ss', fromS.toFixed(3), '-t', seconds.toFixed(3), '-i', video, '-vf',
    `scale=${W}:${H},vidstabdetect=result=${path.basename(trf)}:fileformat=1:shakiness=10:accuracy=15:stepsize=4:mincontrast=0.05`, '-f', 'null', '-'], { cwd: tmp });
  const lines = (await readFile(trf, 'utf8')).split('\n').filter((l) => l.startsWith('Frame'));
  await rm(trf, { force: true });
  const steps = lines.map((l) => {
    const lm = [...l.matchAll(/\(LM (-?\d+) (-?\d+) (\d+) (\d+) \d+ [\d.]+ [\d.]+\)/g)].map((m) => ({ vx: +m[1], vy: +m[2], x: +m[3], y: +m[4] }));
    if (lm.length < 8) return { tx: 0, ty: 0, s: 0, r: 0 };
    const tx = median(lm.map((v) => v.vx)), ty = median(lm.map((v) => v.vy));
    let num = 0, den = 0, rn = 0;
    for (const v of lm) {
      const dx = v.x - cx, dy = v.y - cy, ux = v.vx - tx, uy = v.vy - ty;
      num += dx * ux + dy * uy; rn += dx * uy - dy * ux; den += dx * dx + dy * dy;
    }
    return { tx, ty, s: den ? num / den : 0, r: den ? rn / den : 0 };
  });
  let zoom = 1, px = 0, py = 0, rot = 0;
  const q = [0, 0, 0, 0];
  steps.forEach((st, k) => {
    zoom *= 1 + st.s; px += st.tx; py += st.ty; rot += st.r;
    q[Math.min(3, Math.floor((4 * k) / steps.length))] += st.s;
  });
  const sm = steps.map((_, k) => {
    const w = steps.slice(Math.max(0, k - 2), k + 3);
    return { x: w.reduce((n, s) => n + s.tx, 0) / w.length, y: w.reduce((n, s) => n + s.ty, 0) / w.length };
  });
  const shake = Math.sqrt(steps.reduce((n, s, k) => n + (s.tx - sm[k].x) ** 2 + (s.ty - sm[k].y) ** 2, 0) / Math.max(1, steps.length));
  const r1 = (n: number) => Math.round(n * 10) / 10;
  return {
    zoomPct: r1((zoom - 1) * 100),
    panXPct: r1((px / W) * 100),
    panYPct: r1((py / H) * 100),
    rollDeg: r1((rot * 180) / Math.PI),
    shakePx: Math.round(shake * 100) / 100,
    zoomPerQuarterPct: q.map((v) => r1(v * 100)),
    frames: steps.length,
  };
}

async function duration(video: string): Promise<number> {
  const { stderr } = await exec(FFMPEG, ['-hide_banner', '-i', video], { maxBuffer: 8 * 1024 * 1024 }).catch((e) => e);
  const m = String(stderr).match(/Duration: (\d+):(\d+):([\d.]+)/);
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
}

(async () => {
  await mkdir(out, { recursive: true });
  const tmp = path.join(out, '_tmp');
  await mkdir(tmp, { recursive: true });

  const [run] = await db.select().from(runs).where(eq(runs.id, runId));
  if (!run) throw new Error(`run ${runId} not found`);
  const segs = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index));
  const [project] = await db.select().from(socialProjects).where(eq(socialProjects.runId, runId));
  const [exported] = await db.select().from(projects).where(eq(projects.runId, runId));
  const reference = file(project?.referenceVideoUrl);
  const sameTimeline = project ? Math.abs((run.audioSeconds ?? 0) - project.durationS) < 0.1 : false;
  // Runs made since 2026-11 store each shot's own stretch of the reference (segments.ref_start_s).
  const placed = segs.some((s) => s.refStartS != null);

  const report: Record<string, unknown> = {
    run: { id: run.id, name: run.name, status: run.status, imageProvider: run.imageProvider, videoProvider: run.videoProvider, seconds: run.audioSeconds },
    reference: project ? { url: project.referenceVideoUrl, seconds: project.durationS, sourceUrl: project.sourceUrl } : null,
    sameTimeline,
    note: sameTimeline
      ? null
      : placed
        ? 'The run does not follow the reference second for second (shots skipped or added): each shot is shown against its own stretch of the reference (refStartS); an added scene has no reference row.'
        : 'The run does not follow the reference shot for shot: the reference row of shotN-clip.jpg shows the same clock time, which may be another shot.',
    export: exported?.exportUrl ? { url: exported.exportUrl, exportedAt: exported.exportedAt, seconds: file(exported.exportUrl) ? await duration(file(exported.exportUrl)!) : null } : null,
    shots: [] as unknown[],
  };

  for (const s of segs) {
    const n = s.index + 1;
    if (only && !only.includes(n)) continue;
    const seconds = s.endS - s.startS;
    // Where the shot starts in the reference: its own stretch (a clone that skipped shots is on its own
    // timeline); an older run, the same clock time; an added scene in a newer run, nowhere.
    const refAt = s.refStartS ?? (placed ? null : s.startS);
    const shotReference = refAt != null ? reference : null;
    const clip = file(s.videoUrl);
    const shot: Record<string, unknown> = {
      shot: n,
      startS: s.startS,
      endS: s.endS,
      refStartS: refAt,
      seconds: Math.round(seconds * 1000) / 1000,
      state: s.state,
      error: s.error,
      cameraFixed: s.cameraFixed,
      post: s.post,
      overlayText: s.overlayText,
      frameInstruction: s.framePrompt,
      endFrameInstruction: s.endFramePrompt,
      motionPrompt: s.animationPrompt,
      photos: s.refUrls,
      sheets: {} as Record<string, string>,
    };
    const sheets = shot.sheets as Record<string, string>;

    // Frames: reference | ours | reference end | our end | photos.
    const frameTiles = [file(s.sceneUrl), file(s.frameUrl), file(s.sceneEndUrl), file(s.endFrameUrl), ...(s.refUrls ?? []).map(file)].filter((f): f is string => Boolean(f));
    if (frameTiles.length) {
      const to = path.join(out, `shot${n}-frames.jpg`);
      await hstack(frameTiles, to);
      sheets.frames = to;
    }

    if (clip) {
      shot.clipSeconds = Math.round((await duration(clip)) * 1000) / 1000;
      const moments = [0.03, 0.2, 0.4, 0.6, 0.8, 0.97];
      const ours: string[] = [];
      const refs: string[] = [];
      for (const [k, f] of moments.entries()) {
        const o = path.join(tmp, `s${n}o${k}.jpg`);
        await stillAt(clip, f * seconds, o);
        ours.push(o);
        if (shotReference) {
          const r = path.join(tmp, `s${n}r${k}.jpg`);
          await stillAt(shotReference, refAt! + f * seconds, r);
          refs.push(r);
        }
      }
      const top = path.join(tmp, `s${n}top.jpg`);
      const bottom = path.join(tmp, `s${n}bottom.jpg`);
      await hstack(ours, bottom);
      if (refs.length) {
        await hstack(refs, top);
        await vstack(top, bottom, path.join(out, `shot${n}-clip.jpg`));
      } else {
        await hstack(ours, path.join(out, `shot${n}-clip.jpg`));
      }
      sheets.clip = path.join(out, `shot${n}-clip.jpg`);
      await dense(clip, 0, seconds, path.join(out, `shot${n}-dense.jpg`));
      sheets.dense = path.join(out, `shot${n}-dense.jpg`);
      shot.motionOurs = await motion(clip, 0, seconds, tmp).catch((e) => `failed: ${e.message}`);
    }
    if (shotReference) {
      await dense(shotReference, refAt!, seconds, path.join(out, `shot${n}-ref-dense.jpg`));
      sheets.refDense = path.join(out, `shot${n}-ref-dense.jpg`);
      shot.motionReference = await motion(shotReference, refAt!, seconds, tmp).catch((e) => `failed: ${e.message}`);
    }
    (report.shots as unknown[]).push(shot);
    console.log(`shot ${n} done`);
  }

  const exportFile = file(exported?.exportUrl);
  if (exportFile && !only) {
    const secs = await duration(exportFile);
    await dense(exportFile, 0, secs, path.join(out, 'export-dense.jpg'));
  }

  await rm(tmp, { recursive: true, force: true });
  await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`QC material in ${out}`);
  await pool.end();
})().catch(async (err) => {
  console.error(err);
  await pool.end().catch(() => {});
  process.exit(1);
});
