import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { db } from '../db';
import { editProjects, projects, runs, segments } from '../db/schema';
import { CAPTION_PRESETS, getCaptionPreset } from '../domain/captions';
import { renderRun } from '../render/render';
import { FfmpegError, probeDuration, run as ffmpeg } from '../render/ffmpeg';
import { eraseVideo } from '../render/inpaint';
import { loadCached, localPath, save } from '../storage';
import type { EditShot, EditState } from './types';

/**
 * From an edit's state (lib/videoEdit/types.ts) to what the editor and the
 * render read: one segment per shot with its own clip, the audio master cut
 * from the source the same way, and the spoken words moved onto the new
 * timeline. Clips are cached by everything that makes them, so an edit only
 * re-cuts the shots it touched.
 */

const CUT_VERSION = 'v1';
const FPS = 30;

export interface VideoInfo {
  width: number;
  height: number;
  durationS: number;
  hasAudio: boolean;
}

/** Size, length and whether there is sound, read from ffmpeg's banner. */
export async function probeVideo(file: string): Promise<VideoInfo> {
  const stderr = await ffmpeg(['-i', file, '-f', 'null', '-t', '0.1', '-']).catch((e: FfmpegError) => e.stderr ?? '');
  const size = /Stream #\d+:\d+[^\n]*Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/.exec(stderr);
  const dur = /Duration: (\d+):(\d+):(\d+\.\d+)/.exec(stderr);
  if (!size || !dur) throw new Error('That file could not be read as a video.');
  let width = +size[1];
  let height = +size[2];
  // A phone video stored landscape with a rotation flag plays upright.
  if (/rotation of -?90|rotate\s*:\s*-?90|rotate\s*:\s*270/i.test(stderr)) [width, height] = [height, width];
  return {
    width,
    height,
    durationS: +dur[1] * 3600 + +dur[2] * 60 + parseFloat(dur[3]),
    hasAudio: /Stream #\d+:\d+[^\n]*Audio:/.test(stderr),
  };
}

/** The nearest of the formats the app renders. */
export function aspectOf(w: number, h: number): EditState['aspectRatio'] {
  const r = w / h;
  if (r < 0.8) return '9:16';
  if (r > 1.3) return '16:9';
  return '1:1';
}

export const shotSeconds = (s: EditShot) => Math.max(0.05, (s.to - s.from) / s.speed);

/** atempo takes 0.5–2 per stage: a chain for speeds outside that. */
function atempo(speed: number): string[] {
  const out: string[] = [];
  let left = speed;
  while (left > 2) {
    out.push('atempo=2');
    left /= 2;
  }
  while (left < 0.5) {
    out.push('atempo=0.5');
    left /= 0.5;
  }
  if (Math.abs(left - 1) > 1e-3) out.push(`atempo=${left.toFixed(4)}`);
  return out;
}

/** The crop that pushes a band of burned-in text out of the frame, keeping the aspect. */
function zoomFilter(s: EditShot): string | null {
  if (!s.zoom || s.zoom.amount <= 0) return null;
  const a = Math.min(0.35, Math.max(0.02, s.zoom.amount));
  const keep = s.zoom.band === 'both' ? 1 - 2 * a : 1 - a;
  const top = s.zoom.band === 'bottom' ? 0 : a;
  return `crop=trunc(iw*${keep.toFixed(4)}/2)*2:trunc(ih*${keep.toFixed(4)}/2)*2:(iw-iw*${keep.toFixed(4)})/2:ih*${top.toFixed(4)}`;
}

/**
 * Erase progress per edit while its shots are being cleaned (GET /api/video-edit/[id] shows it),
 * and the erasing under way. On globalThis: each route can have its own copy of this module.
 */
const g = globalThis as unknown as {
  __editErasing?: Map<string, { shot: number; shots: number; done: number; total: number }>;
  __editErasingNow?: Map<string, Promise<string>>;
};
export const erasing = (g.__editErasing ??= new Map());
const erasingNow = (g.__editErasingNow ??= new Map());

const eraseSig = (state: EditState) => (state.erase ?? []).map((a) => [a.x, a.y, a.w, a.h].map((n) => n.toFixed(4)).join(',')).join(';');

/**
 * The shot's stretch with the edit's erase areas filled in, retimed to its
 * speed at FPS, at the source size. Cached by source, stretch, speed and areas;
 * two callers asking for the same one share the work.
 */
async function erasedStretch(state: EditState, s: EditShot, source: string, from: number, len: number, onProgress?: (done: number, total: number) => void): Promise<string> {
  const w = Math.floor(state.width / 2) * 2;
  const h = Math.floor(state.height / 2) * 2;
  const key = `edit-erase|v1|${source}|${from.toFixed(3)}|${len.toFixed(3)}|${s.speed}|${eraseSig(state)}|${w}x${h}`;
  const cached = await loadCached<{ v: string }>(key, 'mp4');
  if (cached) return cached.url;
  const running = erasingNow.get(key);
  if (running) return running;
  const job = (async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'edit-erase-'));
    try {
      const out = path.join(dir, 'e.mp4');
      await eraseVideo({
        input: localPath(source)!,
        from,
        len,
        width: w,
        height: h,
        fps: FPS,
        preFilter: `setpts=(PTS-STARTPTS)/${s.speed}`,
        rects: state.erase ?? [],
        output: out,
        onProgress,
      });
      return (await save({ data: await readFile(out), ext: 'mp4', key, meta: { v: 'erase' } })).url;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  })().finally(() => erasingNow.delete(key));
  erasingNow.set(key, job);
  return job;
}

/**
 * One shot's clip: its stretch of the source (or of its AI edit), erased,
 * zoomed and retimed. Cached. `onProgress` follows the erasing, the slow part.
 */
export async function cutShot(state: EditState, s: EditShot, onProgress?: (done: number, total: number) => void): Promise<string> {
  const source = s.ai ? s.ai.url : state.sourceUrl;
  if (!localPath(source)) throw new Error(`The clip ${source} is not on this machine.`);
  const from = s.ai ? Math.max(0, s.from - s.ai.aiFrom) : s.from;
  const len = s.to - s.from;
  const zoom = zoomFilter(s);
  const erase = state.erase?.length ? eraseSig(state) : '';
  const key = `edit-cut|${CUT_VERSION}|${source}|${from.toFixed(3)}|${len.toFixed(3)}|${s.speed}|${zoom ?? '-'}|${state.width}x${state.height}${erase ? `|erase:${erase}` : ''}`;
  const cached = await loadCached<{ v: string }>(key, 'mp4');
  if (cached) return cached.url;
  // Erasing works on the source picture (the areas are measured on it), before the zoom; it also retimes.
  const erased = erase ? await erasedStretch(state, s, source, from, len, onProgress) : null;
  const file = localPath(erased ?? source)!;
  const w = Math.round(state.width / 2) * 2;
  const h = Math.round(state.height / 2) * 2;
  const vf = [zoom, `scale=${w}:${h}:flags=lanczos`, 'setsar=1', erased ? null : `setpts=(PTS-STARTPTS)/${s.speed}`, erased ? null : `fps=${FPS}`].filter(Boolean).join(',');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'edit-cut-'));
  try {
    const out = path.join(dir, 'c.mp4');
    const range = erased ? [] : ['-ss', from.toFixed(3), '-t', len.toFixed(3)];
    await ffmpeg([...range, '-i', file, '-vf', vf, '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', out]);
    return (await save({ data: await readFile(out), ext: 'mp4', key, meta: { v: CUT_VERSION } })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** A still of a clip (its first, middle or last moment), for the shot strip and the agent's eyes. */
export async function stillOf(clipUrl: string, at: 'start' | 'mid' | 'end', width = 360): Promise<string> {
  const key = `edit-still|${clipUrl}|${at}|${width}`;
  const cached = await loadCached<{ v: string }>(key, 'jpg');
  if (cached) return cached.url;
  const file = localPath(clipUrl)!;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'edit-still-'));
  try {
    const out = path.join(dir, 's.jpg');
    const len = at === 'start' ? 0 : await probeDuration(file);
    const t = at === 'start' ? 0.02 : at === 'mid' ? len / 2 : Math.max(0, len - 0.08);
    await ffmpeg(['-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '3', out]);
    return (await save({ data: await readFile(out), ext: 'jpg', key, meta: { v: 'still' } })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** The audio master: each shot's stretch of the source sound, retimed like its picture, at the chosen level. */
async function buildAudio(state: EditState, total: number): Promise<string> {
  const file = localPath(state.sourceUrl)!;
  const parts = state.shots.map((s) => `${s.from.toFixed(3)}-${s.to.toFixed(3)}@${s.speed}`).join(',');
  const key = `edit-audio|${CUT_VERSION}|${state.sourceUrl}|${state.hasAudio}|${state.audio.volume}|${parts}`;
  const cached = await loadCached<{ v: string }>(key, 'm4a');
  if (cached) return cached.url;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'edit-audio-'));
  try {
    const out = path.join(dir, 'a.m4a');
    if (!state.hasAudio || state.audio.volume <= 0) {
      await ffmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', total.toFixed(3), '-c:a', 'aac', out]);
    } else {
      const chains = state.shots.map(
        (s, i) =>
          `[0:a]atrim=start=${s.from.toFixed(3)}:end=${s.to.toFixed(3)},asetpts=PTS-STARTPTS,${[...atempo(s.speed), `volume=${state.audio.volume}`, 'aresample=48000'].join(',')}[a${i}]`,
      );
      const filter = `${chains.join(';')};${state.shots.map((_, i) => `[a${i}]`).join('')}concat=n=${state.shots.length}:v=0:a=1,apad,atrim=end=${total.toFixed(3)}[out]`;
      await ffmpeg(['-i', file, '-filter_complex', filter, '-map', '[out]', '-ac', '2', '-c:a', 'aac', '-b:a', '192k', out]);
    }
    return (await save({ data: await readFile(out), ext: 'm4a', key, meta: { v: CUT_VERSION } })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** The source's words that fall in the kept shots, moved to where those shots now play. */
export function wordsOnTimeline(state: EditState): { word: string; start: number; end: number }[] {
  const out: { word: string; start: number; end: number }[] = [];
  let t = 0;
  for (const s of state.shots) {
    for (const w of state.words) {
      const mid = (w.start + w.end) / 2;
      if (mid < s.from || mid >= s.to) continue;
      out.push({
        word: w.word,
        start: +(t + (Math.max(w.start, s.from) - s.from) / s.speed).toFixed(3),
        end: +(t + (Math.min(w.end, s.to) - s.from) / s.speed).toFixed(3),
      });
    }
    t += shotSeconds(s);
  }
  return out;
}

/**
 * Write the state into the run: audio master, words, one segment per shot.
 * Returns the timeline length. Segments are replaced as a whole — their count
 * and order follow the shots.
 */
export async function buildRun(editId: string): Promise<{ runId: string; total: number }> {
  const [p] = await db.select().from(editProjects).where(eq(editProjects.id, editId));
  if (!p?.state || !p.runId) throw new Error('This edit has no video yet.');
  const state = p.state;
  if (!state.shots.length) throw new Error('Every shot was removed: keep at least one.');
  const total = +state.shots.reduce((n, s) => n + shotSeconds(s), 0).toFixed(3);

  const clips: string[] = [];
  try {
    for (const [i, s] of state.shots.entries()) {
      clips.push(await cutShot(state, s, (done, total) => erasing.set(editId, { shot: i + 1, shots: state.shots.length, done, total })));
    }
  } finally {
    erasing.delete(editId);
  }
  const frames = await Promise.all(clips.map((c) => stillOf(c, 'start', 540)));
  const audioUrl = await buildAudio(state, total);
  const words = wordsOnTimeline(state);

  await db.transaction(async (tx) => {
    await tx
      .update(runs)
      .set({
        audioUrl,
        audioSeconds: total,
        words: state.captions.on ? words : [],
        script: words.map((w) => w.word).join(' ') || p.name,
        aspectRatio: state.aspectRatio,
        updatedAt: new Date(),
      })
      .where(eq(runs.id, p.runId!));
    await tx.delete(segments).where(eq(segments.runId, p.runId!));
    let t = 0;
    for (const [i, s] of state.shots.entries()) {
      const len = shotSeconds(s);
      await tx.insert(segments).values({
        runId: p.runId!,
        index: i,
        key: `shot-${i + 1}`,
        role: i === 0 ? 'hook' : i === state.shots.length - 1 ? 'cta' : 'body',
        shotType: 'explainer',
        startS: +t.toFixed(3),
        endS: +(t + len).toFixed(3),
        text: s.text?.text || `Shot ${i + 1}`,
        styleId: 'hyper-realism',
        genLength: Math.max(1, Math.ceil(len)),
        generatedSeconds: len,
        mediaSource: 'reference',
        frameUrl: frames[i],
        videoUrl: clips[i],
        rawVideoUrl: clips[i],
        framePrompt: '',
        animationPrompt: s.ai ? `AI edit: ${s.ai.prompt}` : `Source ${s.from.toFixed(2)}–${s.to.toFixed(2)} s`,
        overlayText: s.text?.text || null,
        overlayStyle: s.text ? { position: s.text.position, size: s.text.size, look: 'social', emphasis: 'strong' } : null,
        state: 'video_ready',
      } as typeof segments.$inferInsert);
      t += len;
    }
    const preset = getCaptionPreset(state.captions.preset ?? '') ?? CAPTION_PRESETS[0];
    const [proj] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.runId, p.runId!));
    if (proj) await tx.update(projects).set({ captionStyle: preset.style as unknown as Record<string, unknown> }).where(eq(projects.id, proj.id));
    else await tx.insert(projects).values({ runId: p.runId!, captionStyle: preset.style as unknown as Record<string, unknown> } as typeof projects.$inferInsert);
  });
  return { runId: p.runId, total };
}

/** Build, then render a preview of the whole edit (not an export version). */
export async function buildPreview(editId: string): Promise<string> {
  const { runId } = await buildRun(editId);
  const r = await renderRun(runId, { preview: true });
  await db.update(editProjects).set({ previewUrl: r.url, previewAt: new Date(), updatedAt: new Date() }).where(eq(editProjects.id, editId));
  return r.url;
}

/**
 * The preview rebuilt in the background, not tied to a request: erasing can
 * take many minutes, longer than a request should stay open, and it should
 * finish even when the page is closed. One build per edit at a time; asking
 * again while one runs builds once more after it (the state changed). The
 * promise is the URL of the last build. GET /api/video-edit/[id] shows
 * `previewBuilding` and, if the last one failed, `previewError`.
 */
const gp = globalThis as unknown as {
  __editPreview?: Map<string, { job: Promise<string>; again: boolean }>;
  __editPreviewError?: Map<string, string>;
};
const previewJobs = (gp.__editPreview ??= new Map());
export const previewErrors = (gp.__editPreviewError ??= new Map());

export function previewInBackground(editId: string): Promise<string> {
  const now = previewJobs.get(editId);
  if (now) {
    now.again = true;
    return now.job;
  }
  const entry = { job: null as unknown as Promise<string>, again: false };
  entry.job = (async () => {
    previewErrors.delete(editId);
    try {
      let url = await buildPreview(editId);
      while (entry.again) {
        entry.again = false;
        url = await buildPreview(editId);
      }
      return url;
    } catch (err) {
      previewErrors.set(editId, err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      previewJobs.delete(editId);
    }
  })();
  entry.job.catch(() => {}); // a caller that left must not leave an unhandled rejection
  previewJobs.set(editId, entry);
  return entry.job;
}

export const previewBuilding = (editId: string) => previewJobs.has(editId);

/** The run's segments as the page shows them. */
export async function shotStrip(runId: string) {
  return db
    .select({ index: segments.index, startS: segments.startS, endS: segments.endS, frameUrl: segments.frameUrl, videoUrl: segments.videoUrl, overlayText: segments.overlayText })
    .from(segments)
    .where(eq(segments.runId, runId))
    .orderBy(asc(segments.index));
}
