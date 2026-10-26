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
