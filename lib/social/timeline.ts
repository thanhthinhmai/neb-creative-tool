import type { VoiceLine } from '../voice/lines';

/**
 * Where each piece of our video comes from on the reference's clock.
 *
 * A clone keeps some of the reference's shots, in order, and may add extra
 * scenes between them; kept shots are packed together on a new, shorter
 * timeline. The reference's sound and spoken lines live on the reference's
 * clock, so everything timed by the reference has to be moved onto ours —
 * otherwise a skipped shot made the voice talk over the wrong pictures and
 * the last lines (usually the call to action) fell off the end.
 */

/** How long an optional scene the planner offered (no reference shot behind it) runs, when the user ticks it. */
export const EXTRA_SCENE_SECONDS = 1.5;

export interface Span {
  /** On the reference's clock; null for an extra scene (nothing of the reference plays there). */
  refStart: number | null;
  refEnd: number | null;
  /** On our clock. */
  start: number;
  end: number;
}

/** Spans from an ordered list of pieces: each has its seconds and, when it is a reference shot, its place on the reference. */
export function spansFor(pieces: { seconds: number; refStart: number | null; refEnd: number | null }[]): Span[] {
  let t = 0;
  return pieces.map((p) => {
    const s: Span = { refStart: p.refStart, refEnd: p.refEnd, start: +t.toFixed(3), end: +(t + p.seconds).toFixed(3) };
    t += p.seconds;
    return s;
  });
}

/** True when our timeline is the reference's unchanged (nothing skipped, nothing added). */
export function isIdentity(spans: Span[]): boolean {
  return spans.every((s) => s.refStart !== null && Math.abs(s.refStart - s.start) < 0.01 && Math.abs((s.refEnd ?? 0) - s.end) < 0.01);
}

/**
 * A moment on the reference's clock, on ours. Inside a kept shot it keeps its
 * offset in that shot. In a skipped stretch it moves to the start of the next
 * kept shot; after the last kept shot it lands on our last shot.
 */
export function mapTime(t: number, spans: Span[]): { at: number; kept: boolean } {
  const ref = spans.filter((s) => s.refStart !== null) as (Span & { refStart: number; refEnd: number })[];
  for (const s of ref) if (t >= s.refStart - 1e-6 && t < s.refEnd - 1e-6) return { at: +(s.start + (t - s.refStart)).toFixed(3), kept: true };
  const next = ref.find((s) => s.refStart >= t);
  if (next) return { at: next.start, kept: false };
  const last = spans[spans.length - 1];
  return { at: last ? last.start : 0, kept: false };
}

/**
 * The reference's spoken lines moved onto our timeline: none is dropped. A
 * line from a skipped shot is read at the start of the next kept shot; the
 * lines after the last kept shot (the call to action, usually) are kept and
 * placed so they fit before the end. Lines keep their order. The reader
 * (lib/voice/speak.ts placeLines) then places each read on its mark and
 * speeds a crowded stretch up a little.
 */
export function retimeLines(lines: VoiceLine[], spans: Span[], total: number): VoiceLine[] {
  if (!spans.length || isIdentity(spans)) return lines;
  const lastRefEnd = Math.max(...spans.map((s) => s.refEnd ?? 0));
  const tail = lines.filter((l) => l.start >= lastRefEnd - 1e-6);
  // The lines past the last kept shot share what is left of the timeline, in order.
  const tailSpan = tail.reduce((n, l) => n + Math.max(0.3, l.end - l.start), 0);
  let tailAt = Math.max(0, total - tailSpan);
  let prev = 0;
  return lines.map((l) => {
    const length = Math.max(0.3, l.end - l.start);
    let at: number;
    if (l.start >= lastRefEnd - 1e-6) {
      at = tailAt;
      tailAt += length;
    } else at = mapTime(l.start, spans).at;
    at = Math.max(at, prev);
    prev = at;
    return { ...l, start: +at.toFixed(3), end: +Math.min(total, at + length).toFixed(3) };
  });
}

/** The reference audio to play on our timeline: one cut per kept shot (start, length on the reference), silence for extras. */
export function audioCuts(spans: Span[]): { refStart: number | null; seconds: number }[] {
  return spans.map((s) => ({ refStart: s.refStart, seconds: +(s.end - s.start).toFixed(3) }));
}

/**
 * ffmpeg arguments for the reference's own sound on our timeline: each kept
 * shot's stretch of the reference, in order, silence for an extra scene, with
 * a 15 ms fade at each cut so the joins do not click. Unchanged timeline (or
 * none given): the reference from its start, padded to our length.
 */
export function referenceTrackArgs(reference: string, seconds: number, spans: Span[] | null, out: string): string[] {
  const total = seconds.toFixed(3);
  const cuts = spans ? audioCuts(spans) : [];
  const identity = !spans || spans.every((x) => x.refStart !== null && Math.abs(x.refStart - x.start) < 0.01 && Math.abs((x.refEnd ?? 0) - x.end) < 0.01);
  if (identity) return ['-y', '-i', reference, '-vn', '-af', `apad=whole_dur=${total}`, '-t', total, '-c:a', 'aac', '-b:a', '192k', out];
  const chains = cuts.map((c, i) => {
    const d = c.seconds.toFixed(3);
    const fade = `afade=t=in:d=0.015,afade=t=out:st=${Math.max(0, c.seconds - 0.015).toFixed(3)}:d=0.015`;
    return c.refStart === null
      ? `aevalsrc=0|0:s=44100:d=${d}[c${i}]`
      : `[0:a]atrim=start=${c.refStart.toFixed(3)}:duration=${d},asetpts=PTS-STARTPTS,aresample=44100,aformat=channel_layouts=stereo,apad=whole_dur=${d},atrim=0:${d},${fade}[c${i}]`;
  });
  const graph = `${chains.join(';')};${cuts.map((_, i) => `[c${i}]`).join('')}concat=n=${cuts.length}:v=0:a=1,apad=whole_dur=${total},atrim=0:${total}[out]`;
  return ['-y', '-i', reference, '-filter_complex', graph, '-map', '[out]', '-c:a', 'aac', '-b:a', '192k', out];
}
