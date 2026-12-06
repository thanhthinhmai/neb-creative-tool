import { probeDuration, probeFrames, run as ffmpeg } from '../render/ffmpeg';
import { localPath } from '../storage';
import { flashFramesOf, jumpsOf, motionTrack } from './clipMeasure';
import type { ExportQcIssue } from './clipQcTypes';

/**
 * The autopilot's last check, on the exported video against the reference
 * (no AI, a few ffmpeg passes): the length, a cut at every shot boundary and
 * nowhere else, no stray single frame at a cut, no black or frozen stretch the reference does not have, and
 * sound when the reference has sound. Each clip passed its own check before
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

export async function checkExport(args: {
  exportUrl: string;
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
    ref ? intervals(ref, 'blackdetect=d=0.08:pix_th=0.08', 'black_start', 'black_end').then((l) => onExportTimeline(l, args.shots)) : Promise.resolve([]),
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

  const verdict = issues.some((i) => i.severity === 'severe') ? 'fail' : issues.length ? 'warn' : 'pass';
  return { verdict, issues };
}
