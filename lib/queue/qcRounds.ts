import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { runs, segments } from '../db/schema';
import { clipSecondsFor } from '../providers';
import { probeDuration, run as ffmpeg } from '../render/ffmpeg';
import { localPath } from '../storage';
import { imageBlock, isMock, qcModel, structured } from '../social/analyze';
import { notesText, qcNotesFor, runReference, shotWindow } from '../social/clipQc';
import type { QcRound, QcRounds, SpeedRow } from '../social/clipQcTypes';

/**
 * The whole-run QC rounds, after every frame and clip passed its own check
 * (lib/social/clipQc.ts). A shot can pass alone and still be wrong next to the
 * others: another pair of shorts in shot 8, a different person in shot 3, one
 * clip at 1.9× between clips at 1.0×.
 *
 *   framesRound  all start frames side by side (Claude)
 *   clipsRound   start, middle and end of every clip next to the reference's
 *                middle, in order (Claude)
 *   speedRound   how fast every clip plays (measured, no Claude)
 *
 * Results go to runs.qc_rounds with the frames/clips they looked at (`key`), so
 * a round runs again only after something it saw changed. The auto-fix
 * (lib/queue/autoFix.ts) treats a severe issue on a shot like a red QC.
 */

type Seg = typeof segments.$inferSelect;

const RoundModel = z.object({
  issues: z.array(
    z.object({
      shot: z.number().int(),
      severity: z.enum(['severe', 'minor']),
      note: z.string(),
    }),
  ),
});

const FRAMES_SYSTEM = `
You check the start frames (and end frames, where a shot has one) of all shots
of one product ad together, in order.
Each frame was already checked alone against the product photos; now look
ACROSS the shots. The ad must read as one shoot of one real product:
  - the product is the same in every shot: design, colours, lettering, logos,
    size and fit (a fitted top stays fitted, a box stays the same box);
  - what the person wears with it, their props and accessories stay the same
    unless the shots clearly happen at different times;
  - the person is the same person (face, hair, body, skin, no tattoos
    appearing in one shot);
  - nothing from another brand appears in one shot only;
  - an object the person holds or uses (a snack pouch, a beauty tool, a cup)
    is the very same object in every shot it appears in: same colours, shape,
    size, label. Compare it shot by shot — a white bag in one shot and a
    pink-purple pouch in the next is severe. When the reference shows the
    object in a shot and our frame has none, and the clip will have to make it
    appear, say so (severe): the model will invent another one.
Report only what a viewer would notice as a mistake. Name the shot that is
wrong (the odd one out), not every shot. Severe = the shot must be redone;
minor = worth a look. Report nothing when the shots agree.
Before you report something, name the shot and what in its picture shows it,
and look once for what explains it: the reference doing the same, the shots happening at different times, a crop too small to read. Report
it when it still stands. This is not a reason to soften what you can point to.`;

const CLIPS_SYSTEM = `
You check all clips of one product ad together, in order. Each clip was
already checked alone. For every shot you get one strip: the REFERENCE shot's
middle (left, may be missing), then our clip's start, middle and end. Look
ACROSS the shots and against the reference:
  - continuity across the cuts: the same product, outfit, props and person;
  - no shot far off the reference: a different action, pose or framing than
    the reference's moment, or a still clip where the reference moves;
  - the product never turns into something else in one shot;
  - an object the person holds or uses (a snack pouch, a beauty tool) is the
    same object in every shot it appears in — colour, shape, label — and does
    not pop in from nowhere mid-clip (severe when it differs between shots);
  - a clip that freezes for its last part while the reference still moves
    there (start and middle moving, end stiff) is a mistake.
Report only what a viewer would notice as a mistake, on the shot that is
wrong. Severe = the clip must be redone; minor = worth a look. Report nothing
when the clips hold together.
Before you report something, name the shot and what in its picture shows it,
and look once for what explains it: the reference doing the same, motion blur, a strip too small to read. Report
it when it still stands. This is not a reason to soften what you can point to.`;

const verdictOf = (issues: { severity: string }[]): QcRound['verdict'] =>
  issues.some((i) => i.severity === 'severe') ? 'fail' : issues.length ? 'warn' : 'pass';

export const framesKey = (segs: Seg[]) => segs.map((s) => `${s.frameUrl ?? '-'}|${s.endFrameUrl ?? '-'}`).join(',');
export const clipsKey = (segs: Seg[]) => segs.map((s) => s.videoUrl ?? '-').join(',');

async function notesFor(runId: string): Promise<Anthropic.Beta.BetaContentBlockParam[]> {
  const text = notesText(await qcNotesFor({ runId, index: 0 }).catch(() => ({ template: null, product: null })));
  return text ? [{ type: 'text', text }] : [];
}

export async function framesRound(runId: string, segs: Seg[]): Promise<QcRound> {
  const checkedAt = new Date().toISOString();
  const key = framesKey(segs);
  const shots = segs.filter((s) => s.frameUrl && s.mediaSource !== 'reference');
  if (shots.length < 2 || isMock()) return { key, verdict: 'pass', issues: [], checkedAt };
  try {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    const photos = shots.find((s) => s.refUrls?.length)?.refUrls ?? [];
    if (photos.length) {
      content.push({ type: 'text', text: 'PRODUCT PHOTOS:' });
      for (const p of photos.slice(0, 2)) content.push(await imageBlock(p));
    }
    for (const s of shots) {
      content.push({ type: 'text', text: `SHOT ${s.index + 1}${s.endFrameUrl ? ' (start frame)' : ''}:` }, await imageBlock(s.frameUrl!));
      if (s.endFrameUrl) content.push({ type: 'text', text: `SHOT ${s.index + 1} (end frame):` }, await imageBlock(s.endFrameUrl));
    }
    content.push(...(await notesFor(runId)));
    const out = await structured<z.infer<typeof RoundModel>>({ task: 'qc-frames-round', system: FRAMES_SYSTEM, content, format: RoundModel, model: qcModel() });
    const issues = out.issues.filter((i) => i.shot >= 1 && i.shot <= segs.length);
    return { key, verdict: verdictOf(issues), issues, checkedAt };
  } catch (err) {
    return { key, verdict: 'warn', issues: [], checkedAt, error: err instanceof Error ? err.message : String(err) };
  }
}

/** One frame of a video at `atS`, as a JPEG file. */
async function grab(file: string, atS: number, out: string): Promise<string> {
  await ffmpeg(['-ss', Math.max(0, atS).toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=256:-2', '-q:v', '4', out]);
  return out;
}

export async function clipsRound(runId: string, segs: Seg[]): Promise<QcRound> {
  const checkedAt = new Date().toISOString();
  const key = clipsKey(segs);
  const shots = segs.filter((s) => s.videoUrl && localPath(s.videoUrl) && s.mediaSource !== 'reference');
  if (shots.length < 2 || isMock()) return { key, verdict: 'pass', issues: [], checkedAt };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qc-round-'));
  try {
    // Each shot against its own stretch of the reference (shotWindow): a clone that skipped shots is on its own timeline.
    const refRun = await runReference(runId).catch(() => null);
    const ref = refRun ? localPath(refRun.url) : null;
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    for (const s of shots) {
      const file = localPath(s.videoUrl!)!;
      const len = (await probeDuration(file).catch(() => 0)) || s.endS - s.startS;
      const parts: string[] = [];
      const win = refRun ? shotWindow(s, refRun.sameTimeline) : null;
      if (ref && win) parts.push(await grab(ref, (win.startS + win.endS) / 2, path.join(dir, `r${s.index}.jpg`)).catch(() => ''));
      for (const [n, f] of [0.05, 0.5, 0.95].entries()) parts.push(await grab(file, len * f, path.join(dir, `o${s.index}-${n}.jpg`)));
      const ok = parts.filter(Boolean);
      const out = path.join(dir, `s${s.index}.jpg`);
      // One height for all: a clip whose shape differs a little from the reference's
      // (Grok's 720p against a 1080×1920 reference: 466 against 456 px) cannot be stacked otherwise.
      const fit = ok.map((_, i) => `[${i}:v]scale=-2:456,setsar=1[v${i}]`).join(';');
      await ffmpeg([...ok.flatMap((p) => ['-i', p]), '-filter_complex', `${fit};${ok.map((_, i) => `[v${i}]`).join('')}hstack=inputs=${ok.length}`, '-q:v', '4', out]);
      content.push(
        { type: 'text', text: `SHOT ${s.index + 1}${ref && win ? ' (reference middle, then ours: start, middle, end)' : ' (ours: start, middle, end)'}:` },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: (await readFile(out)).toString('base64') } },
      );
    }
    content.push(...(await notesFor(runId)));
    const res = await structured<z.infer<typeof RoundModel>>({ task: 'qc-clips-round', system: CLIPS_SYSTEM, content, format: RoundModel, model: qcModel() });
    const issues = res.issues.filter((i) => i.shot >= 1 && i.shot <= segs.length);
    return { key, verdict: verdictOf(issues), issues, checkedAt };
  } catch (err) {
    return { key, verdict: 'warn', issues: [], checkedAt, error: err instanceof Error ? err.message : String(err) };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * How much a video moves over [fromS, fromS + seconds): the mean difference
 * between frames 1/15 s apart, on a small grey copy (0 = still). Our clip and
 * the reference are measured the same way, so their ratio says whether ours
 * moves as much as the shot it copies — 0.4–0.6 was the "lệch so với video
 * gốc" the user saw on the Dodgers clone, a still clip where the reference moves.
 */
export async function motionOf(file: string, fromS: number, seconds: number): Promise<number | null> {
  const curve = await motionCurve(file, fromS, seconds);
  return curve?.length ? curve.reduce((n, v) => n + v, 0) / curve.length : null;
}

/** The frame-to-frame difference at 15 fps over [fromS, fromS + seconds), one value per 1/15 s; null when it cannot be read. */
export async function motionCurve(file: string, fromS: number, seconds: number): Promise<number[] | null> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qc-motion-'));
  try {
    await ffmpeg(
      ['-ss', Math.max(0, fromS).toFixed(3), '-t', seconds.toFixed(3), '-i', file, '-an', '-vf',
        'fps=15,scale=180:-2,format=gray,tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=m.txt', '-f', 'null', '-'],
      { cwd: dir },
    );
    const values = (await readFile(path.join(dir, 'm.txt'), 'utf8'))
      .split(/\r?\n/)
      .map((l) => /YAVG=([\d.]+)/.exec(l)?.[1])
      .filter((v): v is string => Boolean(v))
      .map(Number);
    return values.length ? values : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Below this the reference stretch is as good as still (frame difference, 0–255): no ratio is judged. */
export const STILL_REFERENCE = 0.6;

/** What the speed round looked at: the clips and the limits (changing them in Settings runs it again). */
export const speedKey = (segs: Seg[], l: SpeedLimits) =>
  `${clipsKey(segs)}|${l.min}-${l.max}|${l.motion ? `${l.motion.min}-${l.motion.max}-${l.motion.skipStill}` : 'no-motion'}`;

export interface SpeedLimits {
  min: number;
  max: number;
  motion?: { min: number; max: number; skipStill: boolean } | null;
}

/**
 * How fast each copied clip plays: the stretch of the vendor's clip that is
 * used (post.fromS..toS, else all of it) squeezed into the shot. A person is
 * held to real time (the user saw 1.0× next to 1.9× as "lúc nhanh lúc chậm");
 * a product shot may be squeezed — that was the user's choice.
 */
export async function speedRound(runId: string, segs: Seg[], videoProvider: string | null, limits: SpeedLimits): Promise<NonNullable<QcRounds['speed']>> {
  const shots: SpeedRow[] = [];
  // Each shot against its own stretch of the reference (shotWindow): a clone that skipped shots is on its own timeline.
  const refRun = limits.motion ? await runReference(runId).catch(() => null) : null;
  const ref = refRun ? localPath(refRun.url) : null;
  for (const s of segs) {
    if (!s.videoUrl || !(s.sceneUrl || s.fitToShot) || s.mediaSource === 'reference') continue;
    const shotS = s.endS - s.startS;
    if (!(shotS > 0)) continue;
    let raw = s.generatedSeconds ?? 0;
    if (!(raw > 0) && s.rawVideoUrl && localPath(s.rawVideoUrl)) raw = await probeDuration(localPath(s.rawVideoUrl)!).catch(() => 0);
    if (!(raw > 0)) raw = clipSecondsFor(videoProvider, s.genLength);
    const from = s.post?.fromS ?? 0;
    const to = s.post?.toS && s.post.toS > from ? Math.min(s.post.toS, raw) : raw;
    const speed = Math.round(((to - from) / shotS) * 100) / 100;
    const person = s.shotType === 'character';
    const reasons: string[] = [];
    if (person && (speed < limits.min || speed > limits.max)) reasons.push(`plays at ${speed}× (allowed ${limits.min}–${limits.max}×)`);
    let motion: number | null = null;
    let stillReference = false;
    const ours = localPath(s.videoUrl);
    const win = refRun ? shotWindow(s, refRun.sameTimeline) : null;
    if (limits.motion && ref && win && ours) {
      const [m, r] = await Promise.all([motionOf(ours, 0, shotS), motionOf(ref, win.startS, shotS)]);
      if (m != null && r != null) {
        stillReference = r < STILL_REFERENCE;
        motion = r > 0 ? Math.round((m / r) * 100) / 100 : null;
        const judged = motion != null && !(stillReference && limits.motion.skipStill);
        if (judged && motion! < limits.motion.min) reasons.push(`moves ${motion}× as much as the reference (too still; at least ${limits.motion.min}×)`);
        if (judged && motion! > limits.motion.max) reasons.push(`moves ${motion}× as much as the reference (too much; at most ${limits.motion.max}×)`);
      }
    }
    shots.push({ shot: s.index + 1, speed, person, motion, stillReference, reason: reasons.join('; ') || null, verdict: reasons.length ? 'fail' : 'pass' });
  }
  return {
    key: speedKey(segs, limits),
    verdict: shots.some((r) => r.verdict === 'fail') ? 'fail' : 'pass',
    shots,
    checkedAt: new Date().toISOString(),
  };
}

export async function loadRun(runId: string) {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId));
  const segs = run ? await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index)) : [];
  return { run, segs };
}

/** Write part of runs.qc_rounds, keeping the rest. */
export async function saveRounds(runId: string, patch: Partial<QcRounds>): Promise<QcRounds> {
  const [row] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, runId));
  const next: QcRounds = { ...(row?.q ?? {}), ...patch };
  await db.update(runs).set({ qcRounds: next }).where(eq(runs.id, runId));
  return next;
}

/** The user stopped the auto-fix of this run (Stop auto-fix). Read from the database, so the worker and the app both see it. */
export async function autoFixStoppedByUser(runId: string): Promise<boolean> {
  const [row] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, runId));
  return Boolean(row?.q?.autoFix?.byUser && row.q.autoFix.state === 'stopped');
}
