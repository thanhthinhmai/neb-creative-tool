/**
 * Which app video a post found on one of our channels probably is: pure
 * scoring, checked by scripts/check-channels.ts. The candidates are the videos
 * tagged to that channel and still to post there (lib/channels/suggest.ts).
 *
 *   date     the post's published day near the tag's planned time (±3 days; the
 *            closer the better; a tag with no planned time counts a little)
 *   length   the post's duration near the video's export (within a second or two
 *            is a match; a quarter longer or shorter is nothing)
 *   words    words of the post's title/caption found in the video's name, caption
 *            and hashtags
 *
 * Never suggested (the owner's rule after UI test round 3, where an 11 s video
 * was offered for a 51 s post on the date alone):
 *   - a planned time more than 3 days from the post;
 *   - a clear length mismatch: both lengths known and apart by more than
 *     max(3 s, 35% of the longer) (lengthMismatch);
 *   - the date alone: besides the date it needs the length to match (within
 *     1.5 s or about an eighth) or a word in common.
 * The rest need MATCH_MIN to show.
 */

export const MATCH_WINDOW_DAYS = 3;
export const MATCH_MIN = 0.4;
const WEIGHT = { date: 0.5, length: 0.3, words: 0.2 } as const;
const DAY = 86_400_000;
/** Lengths further apart than max(LENGTH_GAP_S, LENGTH_GAP_SHARE of the longer) are not the same video. */
export const LENGTH_GAP_S = 3;
export const LENGTH_GAP_SHARE = 0.35;

/** Both lengths known and clearly different: more than max(3 s, 35% of the longer) apart. */
export function lengthMismatch(a: number | null, b: number | null): boolean {
  if (a == null || b == null || !(a > 0) || !(b > 0)) return false;
  return Math.abs(a - b) > Math.max(LENGTH_GAP_S, LENGTH_GAP_SHARE * Math.max(a, b));
}

export interface MatchPost {
  publishedAt: Date | null;
  durationS: number | null;
  title: string;
}

export interface MatchCandidate {
  runId: string;
  targetId: string | null;
  plannedAt: Date | null;
  /** The export's length (or the voice's, when no export says). */
  durationS: number | null;
  /** The video's name, the tag's caption and hashtags. */
  text: string;
}

export interface MatchResult {
  runId: string;
  targetId: string | null;
  score: number;
  reasons: string[];
}

const STOP = new Set(
  'the and for with you your our this that from are was have has not but all can will just out new now get how why what when who its it’s into more most very best off over only than then them they too use video videos shorts short fyp foryou foryoupage viral trending'.split(
    ' ',
  ),
);

/** "Linen Shirt #summer — 50% OFF!" → ["linen", "shirt", "summer", "off"]: lower case, 3+ letters, no common words, each once. */
export function words(s: string): string[] {
  const out = new Set<string>();
  for (const w of s.toLowerCase().normalize('NFC').split(/[^\p{L}\p{N}]+/u)) {
    if (w.length < 3 || /^\d+$/.test(w) || STOP.has(w)) continue;
    out.add(w);
  }
  return [...out];
}

/** Share of the smaller word set found in the other (0–1), and the words in common. */
export function wordOverlap(a: string, b: string): { share: number; common: string[] } {
  const A = words(a);
  const B = new Set(words(b));
  if (!A.length || !B.size) return { share: 0, common: [] };
  const common = A.filter((w) => B.has(w));
  return { share: common.length / Math.min(A.length, B.size), common };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** One candidate against one post: its score and reasons, or null when it cannot be the post. */
export function scoreMatch(post: MatchPost, c: MatchCandidate): MatchResult | null {
  const reasons: string[] = [];
  let score = 0;

  // Date: the strongest sign. Outside the window it is not this post.
  if (post.publishedAt && c.plannedAt) {
    const days = Math.abs(post.publishedAt.getTime() - c.plannedAt.getTime()) / DAY;
    if (days > MATCH_WINDOW_DAYS) return null;
    score += WEIGHT.date * (1 - days / (MATCH_WINDOW_DAYS + 0.5));
    const d = Math.round(days);
    reasons.push(d === 0 ? 'posted on its planned day' : `posted ${plural(d, 'day')} ${post.publishedAt < c.plannedAt ? 'before' : 'after'} its planned time`);
  } else if (!c.plannedAt) {
    score += WEIGHT.date * 0.2;
  }

  // Length: a re-encode moves it by a frame or two, never by a third.
  if (lengthMismatch(post.durationS, c.durationS)) return null;
  let lengthMatch = false;
  if (post.durationS != null && c.durationS != null && post.durationS > 0 && c.durationS > 0) {
    const diff = Math.abs(post.durationS - c.durationS);
    const rel = diff / Math.max(post.durationS, c.durationS);
    const s = diff <= 1.5 ? 1 : Math.max(0, 1 - rel / 0.25);
    score += WEIGHT.length * s;
    lengthMatch = s >= 0.5;
    if (lengthMatch) reasons.push(`length ${Math.round(post.durationS)}s vs ${Math.round(c.durationS)}s`);
  }

  // Words of the title / caption.
  const { share, common } = wordOverlap(post.title, c.text);
  if (common.length) {
    score += WEIGHT.words * Math.min(1, share * 1.5);
    reasons.push(`${plural(common.length, 'word')} in common (${common.slice(0, 3).join(', ')})`);
  }

  // The date alone is never enough: the length must match or a word be shared.
  if (!lengthMatch && !common.length) return null;

  return { runId: c.runId, targetId: c.targetId, score: Math.round(score * 1000) / 1000, reasons };
}

/** The best candidates for a post (MATCH_MIN or more), best first, at most `limit`; each run once. */
export function suggestMatches(post: MatchPost, cands: MatchCandidate[], limit = 2): MatchResult[] {
  const best = new Map<string, MatchResult>();
  for (const c of cands) {
    const r = scoreMatch(post, c);
    if (!r || r.score < MATCH_MIN) continue;
    const had = best.get(r.runId);
    if (!had || had.score < r.score) best.set(r.runId, r);
  }
  return [...best.values()].sort((a, b) => b.score - a.score || a.runId.localeCompare(b.runId)).slice(0, limit);
}
