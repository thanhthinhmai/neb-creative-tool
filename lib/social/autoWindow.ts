import type { segments } from '../db/schema';
import { probeDuration } from '../render/ffmpeg';
import { localPath } from '../storage';
import { compareTracks, measureIssues, MEASURE_LIMITS, motionTrack, type ClipMeasure, type MotionTrack } from './clipMeasure';
import type { QcIssue } from './clipQcTypes';

/**
 * The free fix before any regeneration: find the stretch of the vendor's clip
 * (segments.rawVideoUrl) whose motion, squeezed into the shot, follows the
 * reference best — what was done by hand on the Rays clone (shot 2: seconds
 * 1.6–2.7 of the 8 s clip instead of all of it; shot 4: the turn without the
 * wobble and the jump at the end). Measured only (lib/social/clipMeasure.ts):
 * the vendor's clip is read once, each candidate stretch is its motion track
 * re-timed, so hundreds of stretches cost one ffmpeg pass. The winner is then
 * cut for real and measured again before it is used (lib/queue/autoFix.ts).
 */

type Seg = typeof segments.$inferSelect;

export interface WindowPick {
  fromS: number;
  toS: number;
  speed: number;
  score: number;
  issues: QcIssue[];
  measure: ClipMeasure;
  /** The score of the stretch the shot uses now. */
  currentScore: number;
}

/** Lower is better: severe faults first, then how far timing, amount and the end are off. */
export function scoreOf(m: ClipMeasure, issues: QcIssue[]): number {
  const L = MEASURE_LIMITS;
  const severe = issues.filter((i) => i.severity === 'severe' && i.kind !== 'other').length;
  const minor = issues.filter((i) => i.severity === 'minor' && i.kind !== 'other').length;
  const limit = Math.max(L.timingAbs, L.timingRel * m.seconds);
  const timing = m.timingS != null ? m.timingS / limit : 0;
  const amount = m.amount != null && m.amount > 0 ? Math.abs(Math.log(m.amount)) : 0;
  const tail = m.tailOurs != null && m.tailRef != null ? Math.max(0, m.tailOurs - m.tailRef) * 0.5 : 0;
  return severe * 10 + minor * 2 + timing + amount + tail;
}

/** The track of raw[fromS, fromS + len) as it plays squeezed into `seconds`. */
function retime(raw: MotionTrack, fromS: number, len: number, seconds: number, span: number): MotionTrack {
  const speed = len / seconds;
  const out: MotionTrack = { t: [], whole: [], edges: [] };
  for (let i = 0; i < raw.t.length; i++) {
    const t = (raw.t[i] - fromS) / speed;
    if (t < 0 || t >= span) continue;
    out.t.push(t);
    // Per second of the played clip: the same change in less time.
    out.whole.push(raw.whole[i] * speed);
    out.edges.push(raw.edges[i] * speed);
  }
  return out;
}

/** The `count` best distinct stretches, best first (empty when the clip or the reference cannot be read). */
export async function bestWindows(
  seg: Pick<Seg, 'rawVideoUrl' | 'startS' | 'endS' | 'post' | 'shotType' | 'generatedSeconds'>,
  referenceUrl: string,
  limits: { speedMin: number; speedMax: number },
  count = 3,
  /** Where the shot starts in the reference video (lib/social/clipQc.ts shotWindow); its place in the run by default. */
  referenceStartS: number = seg.startS,
): Promise<WindowPick[]> {
  const rawFile = seg.rawVideoUrl ? localPath(seg.rawVideoUrl) : null;
  const refFile = localPath(referenceUrl);
  if (!rawFile || !refFile) return [];
  const rawLen = (await probeDuration(rawFile).catch(() => 0)) || seg.generatedSeconds || 0;
  const seconds = seg.endS - seg.startS;
  if (!(rawLen > 0) || !(seconds > 0)) return [];
  const span = Math.max(0.3, seconds - 0.05);
  const [raw, ref] = await Promise.all([motionTrack(rawFile, 0, rawLen), motionTrack(refFile, referenceStartS, span)]);
  if (!raw || !ref) return [];
  const person = seg.shotType === 'character';
  // A person plays near real time (the user's "lúc nhanh lúc chậm"); a product shot may be squeezed, up to all of the clip.
  const minLen = Math.max(0.3, seconds * (person ? limits.speedMin : 0.8));
  const maxLen = Math.min(rawLen, seconds * (person ? limits.speedMax : rawLen / seconds));
  if (minLen > maxLen) return [];

  const judge = (fromS: number, len: number) => {
    const m = compareTracks(retime(raw, fromS, len, seconds, span), ref, span, { person });
    const issues = measureIssues(m);
    return { m, issues, score: scoreOf(m, issues) };
  };

  const lens: number[] = [];
  const steps = 24;
  for (let k = 0; k <= steps; k++) lens.push(minLen * Math.pow(maxLen / minLen, k / steps));
  const all: { fromS: number; len: number; m: ClipMeasure; issues: QcIssue[]; score: number }[] = [];
  for (const len of lens) {
    for (let fromS = 0; fromS + len <= rawLen + 1e-6; fromS += 0.1) all.push({ fromS, len, ...judge(fromS, len) });
  }
  all.sort((x, y) => x.score - y.score);
  // Distinct stretches: a runner-up 0.1 s away from the winner shows the same frames.
  const picked: typeof all = [];
  for (const c of all) {
    if (picked.length >= count) break;
    if (picked.some((p) => Math.abs(p.fromS - c.fromS) < 0.5 && Math.abs(p.fromS + p.len - (c.fromS + c.len)) < 0.5)) continue;
    picked.push(c);
  }
  const curFrom = seg.post?.fromS ?? 0;
  const curTo = seg.post?.toS && seg.post.toS > curFrom ? Math.min(seg.post.toS, rawLen) : rawLen;
  const currentScore = +judge(curFrom, curTo - curFrom).score.toFixed(2);
  return picked.map((b) => ({
    fromS: Math.round(b.fromS * 100) / 100,
    toS: Math.round(Math.min(rawLen, b.fromS + b.len) * 100) / 100,
    speed: Math.round((b.len / seconds) * 100) / 100,
    score: +b.score.toFixed(2),
    issues: b.issues,
    measure: b.m,
    currentScore,
  }));
}
