import { probeDuration, probeFrames, run as ffmpeg } from '../render/ffmpeg';
import { localPath } from '../storage';
import { flashFramesOf, jumpShare, jumpsNear, jumpsOf, MEASURE_LIMITS, motionTrack } from './clipMeasure';
import type { ExportQcIssue } from './clipQcTypes';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { overlayParts, overlayPlacement, type OverlayStyle } from '../domain/captions';

/**
 * The autopilot's last check, on the exported video against the reference
 * (no AI, a few ffmpeg passes): the length, a cut at every shot boundary and
 * nowhere else, no stray single frame at a cut, no black or frozen stretch the reference does not have,
 * on-screen text that can be read, in one colour, and sound when the reference has sound. Each clip passed its own check before
 * this; what is left to catch here is what the render did to them.
 */

interface Interval {
  from: number;
  to: number;
}

const overlaps = (a: Interval, list: Interval[], pad = 0.15) => list.some((b) => a.from < b.to + pad && b.from < a.to + pad);

async function intervals(file: string, filter: string, startKey: string, endKey: string): Promise<Interval[]> {
  const stderr = await ffmpeg(['-i', file, '-an', '-vf', filter, '-f', 'null', '-']).catch((e: { stderr?: string }) => e.stderr ?? '');
  const out: Interval[] = [];
  let from: number | null = null;
  for (const m of stderr.matchAll(new RegExp(`(${startKey}|${endKey})[:=]\\s*([\\d.]+)`, 'g'))) {
    const v = Number(m[2]);
    if (m[1] === startKey) from = v;
    else if (from != null) {
      out.push({ from, to: v });
      from = null;
    }
  }
  if (from != null) out.push({ from, to: Number.POSITIVE_INFINITY });
  return out;
}

async function hasAudio(file: string): Promise<boolean> {
  const stderr = await ffmpeg(['-i', file]).catch((e: { stderr?: string }) => e.stderr ?? '');
  return /Stream #\d+:\d+.*Audio:/.test(stderr);
}

/**
 * The reference's black or frozen stretches, moved onto the export's timeline.
 * When no shot says where it starts in the reference, the export is on the
 * reference's own timeline and the stretches stand as they are. Otherwise (a
 * clone that skipped shots) each shot takes the stretches of its own part of
 * the reference; a shot with no part of it (an added scene) takes none.
 */
function onExportTimeline(list: Interval[], shots: { startS: number; endS: number; refStartS?: number | null }[]): Interval[] {
  if (!shots.some((s) => s.refStartS != null)) return list;
  const out: Interval[] = [];
  for (const s of shots) {
    if (s.refStartS == null) continue;
    const end = s.refStartS + (s.endS - s.startS);
    const offset = s.startS - s.refStartS;
    for (const b of list) {
      const from = Math.max(b.from, s.refStartS);
      const to = Math.min(b.to, end);
      if (to > from) out.push({ from: from + offset, to: to + offset });
    }
  }
  return out;
}

/** On-screen text as the export draws it, for the legibility check. */
export interface ExportCaption {
  text: string;
  startS: number;
  endS: number;
  y: number;
  height: number;
  /** The letters' fill, '#RRGGBB'. */
  colour: string;
}

/**
 * The captions with nothing behind them but the picture (no plate, outline or glow) in the export's own
 * seconds. None when the Editor restyled the text: its look is then the user's choice.
 */
export function plainCaptions(segs: { startS: number; endS: number; overlayText: string | null; overlayStyle: OverlayStyle | null }[], speed: number, restyled: boolean): ExportCaption[] {
  if (restyled) return [];
  return segs.flatMap((s) => {
    const st = s.overlayStyle;
    if (!s.overlayText?.trim() || st?.look !== 'social' || st.plate || st.outline || st.glow || st.emphasis) return [];
    const at = overlayPlacement(st);
    return overlayParts(s.startS, s.endS, s.overlayText, st).map((p) => ({ text: p.text, startS: p.start / speed, endS: p.end / speed, ...at, colour: st.colour ?? '#FFFFFF' }));
  });
}

/** Letters this close in luma (0–255) to the picture behind them cannot be read; under the second, only with effort. */
const CAPTION_LOST = 45;
const CAPTION_WEAK = 80;

/** How far the letters stand out from the picture behind them: the middle luma of the caption's band (letters fill well under half of it) against their fill. */
async function captionContrast(file: string, c: ExportCaption): Promise<number | null> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'caption-qc-'));
  try {
    const h = Math.min(0.3, c.height * 2.4);
    const y = Math.min(1 - h, Math.max(0, c.y - h / 2));
    await ffmpeg(['-ss', ((c.startS + c.endS) / 2).toFixed(3), '-i', file, '-frames:v', '1', '-vf', `crop=iw*0.6:ih*${h.toFixed(4)}:iw*0.2:ih*${y.toFixed(4)},format=gray`, '-f', 'rawvideo', 'b.raw'], { cwd: dir });
    const band = [...(await readFile(path.join(dir, 'b.raw')))].sort((a, b) => a - b);
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(c.colour);
    if (!band.length || !m) return null;
    const [r, g, b] = m.slice(1).map((v) => parseInt(v, 16));
    return Math.abs(0.299 * r + 0.587 * g + 0.114 * b - band[Math.floor(band.length / 2)]);
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function checkExport(args: {
  exportUrl: string;
  /** Text drawn straight on the picture (plainCaptions); left out = not checked. */
  captions?: ExportCaption[];
  /**
   * Where each shot starts and ends in the finished video, seconds; and, for a
   * run not on the reference's timeline, where it starts in the reference
   * (lib/social/clipQc.ts exportReference).
   */
  shots: { startS: number; endS: number; refStartS?: number | null }[];
  referenceUrl: string | null;
}): Promise<{ verdict: 'pass' | 'warn' | 'fail'; issues: ExportQcIssue[] }> {
  const file = localPath(args.exportUrl);
  if (!file) return { verdict: 'fail', issues: [{ kind: 'length', severity: 'severe', shot: null, atS: null, note: 'the export is not a local file' }] };
  const ref = args.referenceUrl ? localPath(args.referenceUrl) : null;
  const issues: ExportQcIssue[] = [];
  const shotAt = (t: number) => {
    const i = args.shots.findIndex((s) => t >= s.startS && t < s.endS);
    return i >= 0 ? i + 1 : null;
  };
  /** The same moment in the reference: the export's own time, or the shot's own stretch of it. */
  const refTime = (t: number): number | null => {
    if (!args.shots.some((s) => s.refStartS != null)) return t;
    const s = args.shots.find((x) => t >= x.startS && t < x.endS);
    return s?.refStartS != null ? s.refStartS + (t - s.startS) : null;
  };
  const expected = args.shots.length ? args.shots[args.shots.length - 1].endS : 0;
  const length = await probeDuration(file).catch(() => 0);
  if (!(length > 0)) return { verdict: 'fail', issues: [{ kind: 'length', severity: 'severe', shot: null, atS: null, note: 'the export holds no readable video' }] };
  if (expected > 0 && Math.abs(length - expected) > 0.15) {
    issues.push({ kind: 'length', severity: 'severe', shot: null, atS: null, note: `${length.toFixed(2)}s long, the ad is ${expected.toFixed(2)}s` });
  }

  // Cuts: a jump in the picture is right only at a shot boundary.
  const track = await motionTrack(file, 0, length);
  const bounds = args.shots.slice(1).map((s) => s.startS);
  if (track) {
    for (const j of jumpsOf(track)) {
      if (bounds.some((b) => Math.abs(b - j.atS) < 0.1)) continue;
      // One area changing at once (scissors snapping shut) is the shot's action, looked at by the clip check.
      const share = await jumpShare(file, j.atS);
      if (share != null && share < MEASURE_LIMITS.jumpShare) continue;
      // The reference changes all at once there too (a light switched on): that is the shot.
      const refJumpAt = refTime(j.atS);
      if (ref && refJumpAt != null && (await jumpsNear(ref, refJumpAt))) continue;
      issues.push({ kind: 'jump', severity: 'severe', shot: shotAt(j.atS), atS: j.atS, note: `the picture jumps at ${j.atS.toFixed(2)}s, inside a shot (${j.ratio}× the frames around it)` });
    }
    // A stray frame at a cut (A A X B B), which the jump check above lets through
    // with every other jump near a cut — unless the reference flashes there too.
    const strays = flashFramesOf(track).filter((f) => bounds.some((b) => Math.abs(b - f.atS) < 0.1));
    if (strays.length) {
      const refTrack = ref
        ? await probeFrames(ref)
            .then((p) => (p.seconds > 0 ? motionTrack(ref, 0, p.seconds) : null))
            .catch(() => null)
        : null;
      const refStrays = refTrack ? flashFramesOf(refTrack) : [];
      const onRefTimeline = !args.shots.some((s) => s.refStartS != null);
      for (const f of strays) {
        // The same moment in the reference: the export's own time, or the cut's shot's start in the reference.
        const k = args.shots.findIndex((s, i) => i > 0 && Math.abs(s.startS - f.atS) < 0.1);
        const refStart = k > 0 ? args.shots[k].refStartS : null;
        const refAt = onRefTimeline ? f.atS : refStart != null ? refStart + (f.atS - args.shots[k].startS) : null;
        if (refAt != null && refStrays.some((r) => Math.abs(r.atS - refAt) < 0.15)) continue;
        issues.push({
          kind: 'flash',
          severity: 'severe',
          shot: shotAt(f.atS),
          atS: f.atS,
          note: `one stray frame at the cut at ${f.atS.toFixed(2)}s: the picture flashes to something else for a single frame (${f.ratio}× the frames around it)`,
        });
      }
    }
    const sorted = [...track.whole].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || 1;
    for (const b of bounds) {
      const near = track.whole.filter((_, i) => Math.abs(track.t[i] - b) < 0.1);
      if (near.length && Math.max(...near) < median * 2.5) {
        issues.push({ kind: 'cut', severity: 'minor', shot: shotAt(b), atS: b, note: `no visible cut at ${b.toFixed(2)}s: the two shots look alike there or a frame is held` });
      }
    }
  }

  // Black and frozen stretches the reference does not have.
  const [black, refBlack, frozen, refFrozen] = await Promise.all([
    intervals(file, 'blackdetect=d=0.08:pix_th=0.08', 'black_start', 'black_end'),
    // Shorter ones count in the reference: its fade can reach black on the last frame only.
    ref ? intervals(ref, 'blackdetect=d=0.03:pix_th=0.1', 'black_start', 'black_end').then((l) => onExportTimeline(l, args.shots)) : Promise.resolve([]),
    intervals(file, 'freezedetect=n=-50dB:d=0.4', 'lavfi.freezedetect.freeze_start', 'lavfi.freezedetect.freeze_end'),
    ref ? intervals(ref, 'freezedetect=n=-50dB:d=0.4', 'lavfi.freezedetect.freeze_start', 'lavfi.freezedetect.freeze_end').then((l) => onExportTimeline(l, args.shots)) : Promise.resolve([]),
  ]);
  for (const b of black) {
    if (overlaps(b, refBlack)) continue;
    const to = Math.min(b.to, length);
    issues.push({ kind: 'black', severity: 'severe', shot: shotAt(b.from), atS: b.from, note: `black from ${b.from.toFixed(2)}s to ${to.toFixed(2)}s, where the reference shows a picture` });
  }
  for (const f of frozen) {
    if (overlaps(f, refFrozen)) continue;
    const to = Math.min(f.to, length);
    issues.push({
      kind: 'frozen',
      severity: to - f.from >= 0.6 ? 'severe' : 'minor',
      shot: shotAt(f.from),
      atS: f.from,
      note: `the picture stands still from ${f.from.toFixed(2)}s to ${to.toFixed(2)}s, where the reference moves`,
    });
  }

  if (ref && (await hasAudio(ref)) && !(await hasAudio(file))) {
    issues.push({ kind: 'sound', severity: 'severe', shot: null, atS: null, note: 'the export has no sound; the reference has' });
  }

  const captions = args.captions ?? [];
  for (const c of captions) {
    const contrast = await captionContrast(file, c);
    if (contrast == null || contrast >= CAPTION_WEAK) continue;
    issues.push({ kind: 'caption', severity: contrast < CAPTION_LOST ? 'severe' : 'minor', shot: shotAt(c.startS + 0.01), atS: c.startS, note: `the text "${c.text.slice(0, 40)}" is hard to read: its colour ${c.colour} is close to the picture behind it` });
  }
  const colours = [...new Set(captions.map((c) => c.colour.toUpperCase()))];
  if (colours.length > 1) issues.push({ kind: 'caption', severity: 'minor', shot: null, atS: null, note: `the on-screen text changes colour from shot to shot (${colours.join(', ')})` });

  const verdict = issues.some((i) => i.severity === 'severe') ? 'fail' : issues.length ? 'warn' : 'pass';
  return { verdict, issues };
}
