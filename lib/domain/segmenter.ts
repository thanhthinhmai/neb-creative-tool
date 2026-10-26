import { GEN_LENGTHS, pickGenLength, type GenLength, type SegmentRole, type WordTiming } from './types';

/**
 * Turn an audio master into the timeline.
 *
 * This runs AFTER the voiceover and BEFORE planning, and its output is
 * immutable for the rest of the run. Every later stage — image prompts,
 * video generation, captions, the editor — reads these boundaries and is
 * forbidden from changing them. That is the whole reason the finished ad
 * lines up with the narration without anyone nudging clips by hand.
 *
 * The segment count is NOT a creative choice. It falls out of one hard
 * constraint: video models generate at most MAX_CLIP_S seconds per clip, and
 * only at the discrete lengths in GEN_LENGTHS. A 5.5s segment must be
 * generated as an 8s clip and trimmed — you pay for all 8.
 *
 * Which is why this is a shortest-path problem, not a greedy loop. A naive
 * left-to-right segmenter of this same script generated 37s of video for 30s
 * of audio (23% pure waste). Choosing cut points to minimise generated
 * seconds — while still preferring to cut where the narration breathes —
 * removes most of that. On a 2-minute VSL run that difference is real money,
 * every single run.
 */

/** Longest clip the video models will generate. */
export const MAX_CLIP_S = GEN_LENGTHS[GEN_LENGTHS.length - 1];

/** Below this, a segment reads as a flicker on screen. */
export const MIN_CLIP_S = 1.6;

/** The opening of the ad, which carries the hook. */
export const HOOK_MAX_S = 6;

/** The closing call to action. */
export const CTA_MAX_S = 8;

/**
 * Cost weights, expressed in "virtual seconds of generated video" so they are
 * directly comparable to the thing we are minimising.
 */
/** Cutting mid-sentence sounds wrong; cutting at a comma is nearly free. */
const PENALTY_MID_SENTENCE = 2.0;
const PENALTY_CLAUSE = 0.35;
const PENALTY_SENTENCE = 0;
/**
 * Charged once per segment. Without it the optimiser emits a swarm of 3s clips
 * (a perfect length fit) — but each clip costs a starter frame, and a wall of
 * 3-second cuts looks frantic.
 */
const PENALTY_PER_SEGMENT = 1.0;

/**
 * How fast the ad cuts, chosen in the wizard. "calm" is the original tuning
 * (shots of ~4.5s); a Grüns test cut that way — nine shots for 39s — felt
 * slow, because a Veo shot holds one small action. Shorter shots cost more
 * clips (every Veo clip is 8s whatever the shot keeps) and more frames.
 */
export type Pace = 'calm' | 'normal' | 'fast';
export const PACES: { id: Pace; label: string; detail: string }[] = [
  { id: 'calm', label: 'Calm', detail: 'shots of ~4–5s · fewest clips' },
  { id: 'normal', label: 'Normal', detail: 'shots of ~3–4s' },
  { id: 'fast', label: 'Fast', detail: 'shots of ~2–3s · most clips' },
];
/**
 * target      the shot length the pace aims for
 * perSegment  the charge per cut (a frame, and how busy the ad looks)
 * genWeight   how much the generated seconds count: they are the whole cost
 *             at calm, but the shorter paces accept more clips to cut more
 *             often (on Veo every clip is 8s anyway, whatever the shot keeps)
 * overlong    the charge per second past the target
 */
const PACE_TUNING: Record<Pace, { target: number; perSegment: number; genWeight: number; overlong: number }> = {
  calm: { target: 5, perSegment: PENALTY_PER_SEGMENT, genWeight: 1, overlong: 0.8 },
  normal: { target: 3.5, perSegment: 0.5, genWeight: 0.5, overlong: 1.5 },
  fast: { target: 2.5, perSegment: 0.3, genWeight: 0.25, overlong: 2.5 },
};
/**
 * How long a single AI-generated shot can hold before it reads as a still.
 * Cost alone would push every segment to the 8s ceiling — cheapest per second
 * of audio, and visually dead. Real performing ads cut every 3-5s; the
 * reference product's own runs average ~4.4s. This term buys back that pace;
 * the length it aims for and the charge per second past it are the pace's
 * (PACE_TUNING above).
 */

export interface PlannedSegment {
  index: number;
  role: SegmentRole;
  /** e.g. "hook-1", "body-7", "cta-1" */
  id: string;
  startS: number;
  endS: number;
  durationS: number;
  text: string;
  /** What we ask the video model for. Always >= durationS; the excess is trimmed. */
  genLength: GenLength;
  words: WordTiming[];
}

const SENTENCE_END = /[.!?]["')\]]?$/;
const CLAUSE_END = /[,;:—–]["')\]]?$/;

function breakPenalty(word: WordTiming): number {
  if (SENTENCE_END.test(word.word)) return PENALTY_SENTENCE;
  if (CLAUSE_END.test(word.word)) return PENALTY_CLAUSE;
  return PENALTY_MID_SENTENCE;
}

interface Cut {
  /** Exclusive end index into `words`. */
  end: number;
  cost: number;
  prev: number;
}

/**
 * Choose cut points minimising  Σ genLength(duration) + breakPenalty + perSegment,
 * subject to MIN_CLIP_S <= duration <= MAX_CLIP_S for every segment.
 *
 * Exact, via dynamic programming over word boundaries. The inner loop is
 * bounded by MAX_CLIP_S of audio, so this is linear in practice.
 */
function optimalCuts(words: WordTiming[], pace: Pace): number[] {
  const { target, perSegment, genWeight, overlong } = PACE_TUNING[pace];
  const n = words.length;
  const t0 = words[0].start;
  const endAt = (i: number) => words[i - 1].end; // time at exclusive index i

  const best: Cut[] = new Array(n + 1);
  best[0] = { end: 0, cost: 0, prev: -1 };

  for (let i = 1; i <= n; i++) {
    let bestCost = Infinity;
    let bestPrev = -1;
    for (let j = i - 1; j >= 0; j--) {
      if (!best[j] || best[j].cost === Infinity) continue;
      const start = j === 0 ? t0 : endAt(j);
      const dur = endAt(i) - start;
      if (dur > MAX_CLIP_S) break; // any smaller j is only longer
      if (dur < MIN_CLIP_S && i !== n) continue; // a runt is only allowed if forced at the tail
      const cost =
        best[j].cost +
        pickGenLength(dur) * genWeight +
        breakPenalty(words[i - 1]) +
        perSegment +
        Math.max(0, dur - target) * overlong;
      if (cost < bestCost) {
        bestCost = cost;
        bestPrev = j;
      }
    }
    best[i] = { end: i, cost: bestCost, prev: bestPrev };
  }

  // Nothing feasible (e.g. the whole script is shorter than MIN, or one word
  // is longer than MAX) — fall back to a single segment.
  if (!best[n] || best[n].cost === Infinity || best[n].prev < 0) return [0, n];

  const cuts: number[] = [n];
  let k = n;
  while (k > 0) {
    k = best[k].prev;
    cuts.push(k);
  }
  return cuts.reverse();
}

function assignRoles(bounds: { start: number; end: number }[], total: number): SegmentRole[] {
  return bounds.map((b, i) => {
    // The opening shot of an ad IS the hook, whatever its length.
    if (i === 0 || b.end <= HOOK_MAX_S) return 'hook';
    if (b.start >= total - CTA_MAX_S) return 'cta';
    return 'body';
  });
}

export interface SegmentPlan {
  segments: PlannedSegment[];
  audioSeconds: number;
  /** Seconds of video we will actually pay to generate (always >= audioSeconds). */
  generatedSeconds: number;
  /** Fraction of generated video that gets trimmed away and thrown out. */
  wasteRatio: number;
}

export function segmentAudio(words: WordTiming[], pace: Pace = 'calm'): SegmentPlan {
  if (words.length === 0) {
    return { segments: [], audioSeconds: 0, generatedSeconds: 0, wasteRatio: 0 };
  }

  const cuts = optimalCuts(words, pace);
  const audioSeconds = +words[words.length - 1].end.toFixed(3);

  const bounds = [];
  for (let c = 0; c < cuts.length - 1; c++) {
    const from = cuts[c];
    const to = cuts[c + 1];
    bounds.push({
      from,
      to,
      start: c === 0 ? words[0].start : words[from - 1].end,
      end: words[to - 1].end,
    });
  }

  const roles = assignRoles(bounds, audioSeconds);
  const counters: Record<SegmentRole, number> = { hook: 0, body: 0, cta: 0 };

  const segments = bounds.map((b, i) => {
    const role = roles[i];
    counters[role] += 1;
    const slice = words.slice(b.from, b.to);
    const durationS = +(b.end - b.start).toFixed(3);
    return {
      index: i,
      role,
      id: `${role}-${counters[role]}`,
      startS: +b.start.toFixed(3),
      endS: +b.end.toFixed(3),
      durationS,
      text: slice.map((w) => w.word).join(' '),
      genLength: pickGenLength(durationS),
      words: slice,
    } satisfies PlannedSegment;
  });

  const generatedSeconds = segments.reduce((a, s) => a + s.genLength, 0);
  return {
    segments,
    audioSeconds,
    generatedSeconds,
    wasteRatio: generatedSeconds === 0 ? 0 : +(1 - audioSeconds / generatedSeconds).toFixed(3),
  };
}
