import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { db } from '../db';
import { runs, segments as segmentsTable, projects, socialTemplates, exportVersions } from '../db/schema';
import { save, localPath } from '../storage';
import { CAPTION_PRESETS, overlayParts, parseHeadline, type CaptionStyle } from '../domain/captions';
import type { WordTiming } from '../domain/types';
import { run as ffmpeg, frameSize } from './ffmpeg';
import { upscaleClip } from './upscale';
import { buildAss } from './captions';
import { atSpeed, isPlaybackSpeed } from '../domain/playbackSpeed';
import { clampVolume, musicBedGraph } from './music';
import { notifyRun } from '../notify/runs';

/**
 * Render a finished MP4.
 *
 * The whole pipeline has been producing a timeline and a pile of clips with no
 * way to get a file out of it. This is that step, and it is deliberately one
 * ffmpeg invocation rather than a pass per clip: trim each clip to the segment
 * it occupies, concatenate, lay the audio master underneath, burn the captions.
 *
 * Two things are load-bearing:
 *
 *   Timing comes only from the segments. Each clip was generated at 3, 5 or 8
 *   seconds and is trimmed to the duration its segment actually occupies. The
 *   audio is not stretched to fit the video; the video is cut to fit the audio.
 *
 *   A missing clip is a hole, not a failure. Roughly one clip in ten comes back
 *   unusable, and a run with one bad clip should still export — with that
 *   segment as a flat card — so the rest can be reviewed.
 */

export interface RenderResult {
  url: string;
  /** The export_versions row this render added. */
  versionId: string;
  aspectRatio: string;
  fit: 'native' | 'crop' | 'blur';
  durationS: number;
  segments: number;
  placeholders: number;
}

const CRF = process.env.RENDER_CRF ?? '20';
const PRESET = process.env.RENDER_PRESET ?? 'veryfast';

/**
 * upscale: each clip's detail redrawn by Real-ESRGAN before it is cut in
 * (lib/render/upscale.ts). Local and free, but minutes per clip on this
 * machine's GPU — so it is asked for, not the default. Cached per clip.
 */
/** The formats a video can also be exported in, next to its own. */
export const EXPORT_RATIOS = ['9:16', '4:5', '1:1', '16:9'] as const;
export type ExportRatio = (typeof EXPORT_RATIOS)[number];

/**
 * How clips of one shape fill another format. Narrower or a little wider: the
 * clip is cropped to fill (cover), keeping its centre — 9:16 to 4:5 or 1:1
 * loses only the top and bottom. Much wider (9:16 to 16:9 would keep a third
 * of the picture): the whole clip sits in the middle over a blurred, enlarged
 * copy of itself, so nothing is cut. Captions and on-screen text are laid out
 * again for the new size, so they are never cropped.
 */
export function fitFor(native: string, target: string): 'native' | 'crop' | 'blur' {
  if (native === target) return 'native';
  const a = frameSize(native);
  const b = frameSize(target);
  return b.w / b.h / (a.w / a.h) > 1.5 ? 'blur' : 'crop';
}

export async function renderRun(
  runId: string,
  opts: {
    upscale?: boolean;
    aspect?: string;
    /** Use these clips (segment id -> clip url) instead of the shots' own, for this render only (a model comparison). */
    clips?: Record<string, string>;
    /** Render the file only: no export version, no change to the project, no notice. */
    preview?: boolean;
  } = {},
): Promise<RenderResult> {
  // What the file is a picture of: everything as it stood when the render read
  // it. A clip redone while this renders is newer than the file (projects.exportedAt).
  const startedAt = new Date();
  const [run] = await db.select().from(runs).where(eq(runs.id, runId));
  if (!run) throw new Error(`Run ${runId} not found`);
  if (!run.audioUrl) throw new Error('This run has no audio master yet.');

  const audioPath = localPath(run.audioUrl);
  if (!audioPath) {
    throw new Error(
      `The audio master is "${run.audioUrl}", which is not a real file. Re-run with ` +
        `TTS_PROVIDER=elevenlabs — there is nothing to render against a mock:// URL.`,
    );
  }

  const rows = (
    await db
      .select()
      .from(segmentsTable)
      .where(eq(segmentsTable.runId, runId))
      .orderBy(asc(segmentsTable.index))
  ).map((r) => (opts.clips?.[r.id] ? { ...r, videoUrl: opts.clips[r.id] } : r));
  if (rows.length === 0) throw new Error('This run has no segments.');

  const [project] = await db.select().from(projects).where(eq(projects.runId, runId));
  const style = (project?.captionStyle as unknown as CaptionStyle) ?? CAPTION_PRESETS[0].style;
  const speed = isPlaybackSpeed(project?.speed) ? project.speed : 1;
  // Its own format, or another one of the same clips (EXPORT_RATIOS).
  const target = opts.aspect && opts.aspect !== run.aspectRatio ? opts.aspect : run.aspectRatio;
  const native = target === run.aspectRatio;
  const fit = fitFor(run.aspectRatio, target);
  const { w, h } = frameSize(target);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'creative-render-'));
  try {
    // Captions live beside the command's working directory. The `subtitles`
    // filter takes a path inside a filter string, where Windows drive letters
    // and backslashes need escaping that is easy to get wrong — running from
    // the file's own directory sidesteps the whole problem.
    const ass = buildAss({
      style,
      words: (run.words ?? []) as WordTiming[],
      width: w,
      height: h,
      headline: parseHeadline(project?.headline),
      // Each shot's text inside its measured in/out times, split where it changes ("A → B").
      overlays: rows
        .filter((r) => r.overlayText)
        .flatMap((r) => overlayParts(r.startS, r.endS, r.overlayText!, r.overlayStyle).map((p) => ({ ...r.overlayStyle, ...p }))),
      durationS: run.audioSeconds ?? 0,
    });
    await writeFile(path.join(dir, 'captions.ass'), ass, 'utf8');

    const inputs: string[] = [];
    const filters: string[] = [];
    let placeholders = 0;

    // One clip at a time: the GPU is the bottleneck, and two at once only share it.
    const sharp = new Map<string, string>();
    if (opts.upscale) {
      for (const seg of rows) {
        if (seg.videoUrl && localPath(seg.videoUrl) && !sharp.has(seg.videoUrl)) {
          sharp.set(seg.videoUrl, await upscaleClip(seg.videoUrl, { w, h }));
        }
      }
    }

    rows.forEach((seg, i) => {
      const duration = +(seg.endS - seg.startS).toFixed(3);
      const source = seg.videoUrl ? (sharp.get(seg.videoUrl) ?? seg.videoUrl) : null;
      const clip = source ? localPath(source) : null;

      // A shot with no clip (refused, failed) shows its start frame, held, rather than a blank slate.
      const still = !clip && seg.frameUrl ? localPath(seg.frameUrl) : null;
      if (clip) {
        inputs.push('-i', clip);
      } else if (still) {
        placeholders++;
        inputs.push('-loop', '1', '-framerate', '30', '-t', String(duration), '-i', still);
      } else {
        placeholders++;
        inputs.push('-f', 'lavfi', '-i', `color=c=0x1c1c1a:s=${w}x${h}:d=${duration}`);
      }

      // trim -> pad -> trim again pins the output to exactly `duration`,
      // whichever way the source is wrong. A clip a few frames short would
      // otherwise pull every later segment out of sync with the audio.
      const timed =
        `[${i}:v]trim=duration=${duration},setpts=PTS-STARTPTS,` +
        `tpad=stop_mode=clone:stop_duration=${duration},` +
        `trim=duration=${duration},setpts=PTS-STARTPTS`;
      if (fit === 'blur') {
        // The whole clip over a blurred, enlarged copy of itself (see fitFor).
        filters.push(
          `${timed},split=2[a${i}][b${i}];` +
            `[a${i}]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=28:2,eq=brightness=-0.06[bg${i}];` +
            `[b${i}]scale=${w}:${h}:force_original_aspect_ratio=decrease[fg${i}];` +
            `[bg${i}][fg${i}]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=yuv420p[v${i}]`,
        );
      } else {
        filters.push(`${timed},scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=30,format=yuv420p[v${i}]`);
      }
    });

    const audioIndex = rows.length;
    inputs.push('-i', audioPath);
    // The music bed chosen in the creator or the editor, looped to the length and ducked under the voice.
    const musicPath = project?.musicUrl ? localPath(project.musicUrl) : null;
    if (musicPath) inputs.push('-stream_loop', '-1', '-i', musicPath);

    const concat = `${rows.map((_, i) => `[v${i}]`).join('')}concat=n=${rows.length}:v=1:a=0[cat]`;
    // Captions are burned in at 1x, THEN the whole picture is sped up — so the
    // captions speed up with it and stay on their words. The voiceover is
    // time-stretched by the same factor with its pitch kept (atempo).
    const burn =
      speed === 1
        ? `[cat]subtitles=captions.ass[vout]`
        : `[cat]subtitles=captions.ass,setpts=PTS/${speed},fps=30[vout]`;
    const seconds = atSpeed(run.audioSeconds ?? 0, speed);
    const audioFilter = musicPath
      ? [
          speed === 1 ? `[${audioIndex}:a]anull[main]` : `[${audioIndex}:a]atempo=${speed}[main]`,
          ...musicBedGraph({ main: '[main]', music: `[${audioIndex + 1}:a]`, seconds, volume: clampVolume(project?.musicVolume) }),
        ].join(';')
      : speed === 1
        ? null
        : `[${audioIndex}:a]atempo=${speed}[aout]`;

    const outName = 'out.mp4';
    const graph = [...filters, concat, burn, ...(audioFilter ? [audioFilter] : [])].join(';');
    if (process.env.RENDER_DEBUG) {
      console.log('[render] cwd', dir);
      console.log('[render] graph tail:', graph.slice(-160));
      console.log('[render] inputs:', inputs.length / 2);
    }
    await ffmpeg(
      [
        ...inputs,
        '-filter_complex',
        graph,
        '-map',
        '[vout]',
        '-map',
        audioFilter ? '[aout]' : `${audioIndex}:a`,
        '-c:v',
        'libx264',
        '-preset',
        PRESET,
        '-crf',
        CRF,
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        // The video is cut to the audio, so end when the audio ends.
        '-shortest',
        '-movflags',
        '+faststart',
        outName,
      ],
      { cwd: dir },
    );

    const mp4 = await readFile(path.join(dir, outName));

    // Deliberately NOT content-addressed. Storage reuses a file whose key
    // matches and discards the new bytes, which is right for a paid vendor call
    // and wrong here: rendering is local, cheap and deterministic, so a cache
    // hit only ever means serving a stale export after a code or caption fix.
    // An earlier version keyed on (run, clips, style) and silently returned the
    // pre-fix file on every re-render.
    const saved = await save({
      data: mp4,
      ext: 'mp4',
      key: `export|${runId}|${target}|${Date.now()}`,
    });

    if (opts.preview) {
      return { versionId: '', aspectRatio: target, fit, url: saved.url, durationS: atSpeed(run.audioSeconds ?? 0, speed), segments: rows.length, placeholders };
    }

    // Every export is kept (export_versions): an earlier one can be downloaded or put back.
    const [version] = await db
      .insert(exportVersions)
      .values({ runId, url: saved.url, aspectRatio: target, native, fit, durationS: atSpeed(run.audioSeconds ?? 0, speed), speed, placeholders })
      .returning({ id: exportVersions.id });

    if (native) {
      await db
        .update(projects)
        .set({ exportUrl: saved.url, exportSpeed: speed, exportedAt: startedAt })
        .where(eq(projects.runId, runId));
      // A Social template saved from this run gets this export as its preview — once; a later export does not replace a preview it already has.
      await db
        .update(socialTemplates)
        .set({ previewUrl: saved.url })
        .where(and(eq(socialTemplates.sourceRunId, runId), isNull(socialTemplates.previewUrl)));
      await notifyRun('video-ready', runId, placeholders ? `${placeholders} shot(s) are placeholders` : null, {
        fileUrl: saved.url,
        data: { exportVersionId: version.id, aspectRatio: target, placeholders },
      });
    }

    return {
      versionId: version.id,
      aspectRatio: target,
      fit,
      url: saved.url,
      durationS: atSpeed(run.audioSeconds ?? 0, speed),
      segments: rows.length,
      placeholders,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
