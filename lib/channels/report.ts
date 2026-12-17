import { dayKey, weekStart } from './calendar';

/**
 * The arithmetic of /channels/report, pure (scripts/check-channels.ts): views
 * gained by week from the stats rows (one per video per day), medians, and
 * posts grouped by what they were made as.
 */

export const REPORT_RANGES = [7, 30, 90] as const;
export type ReportRange = (typeof REPORT_RANGES)[number];

export const readRange = (v: unknown): ReportRange => (REPORT_RANGES.includes(Number(v) as ReportRange) ? (Number(v) as ReportRange) : 30);

/** The Mondays (as "YYYY-MM-DD") of the weeks that [from, to) touches, oldest first. */
export function weeksOf(from: Date, to: Date): string[] {
  const out: string[] = [];
  for (let w = weekStart(from); w < to; w = new Date(w.getFullYear(), w.getMonth(), w.getDate() + 7)) out.push(dayKey(w));
  return out;
}

export interface StatPoint {
  at: Date;
  views: number | null;
}

/**
 * Views gained per week over [from, to), from each video's stats rows: the rise
 * between one row and the next counts in the week of the later row (a fall — a
 * corrected count — counts as nothing). A video's first row counts in full only
 * when the video came out in the range (its views were all gained then); for an
 * older video the first row is only where counting starts.
 */
export function weeklyGains(videos: { since: Date | null; stats: StatPoint[] }[], from: Date, to: Date): Map<string, number> {
  const out = new Map(weeksOf(from, to).map((w) => [w, 0]));
  const add = (at: Date, n: number) => {
    if (at < from || at >= to || n <= 0) return;
    const k = dayKey(weekStart(at));
    out.set(k, (out.get(k) ?? 0) + n);
  };
  for (const v of videos) {
    const pts = v.stats.filter((s): s is { at: Date; views: number } => s.views != null).sort((a, b) => a.at.getTime() - b.at.getTime());
    if (!pts.length) continue;
    if (v.since && v.since >= from) add(pts[0].at, pts[0].views);
    for (let i = 1; i < pts.length; i++) add(pts[i].at, pts[i].views - pts[i - 1].views);
  }
  return out;
}

export function medianOf(xs: (number | null)[]): number | null {
  const v = xs.filter((x): x is number => x != null).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
}

export interface GroupRow {
  key: string;
  posts: number;
  totalViews: number;
  medianViews: number | null;
  /** The median of the posts' ×median scores: how they did against each one's own channel (1 = as usual). */
  medianScore: number | null;
  /** Posts that did far better than their channel usually does. */
  outliers: number;
}

/** The median of real numbers (scores), not rounded. */
export function medianReal(xs: (number | null | undefined)[]): number | null {
  const v = xs.filter((x): x is number => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/**
 * Posts grouped by a dimension (ad kind, template, product, person, video model):
 * count, total and median views, median ×median score and outliers, most viewed first.
 */
export function groupPosts(posts: { key: string; views: number | null; score?: number | null; outlier?: boolean }[]): GroupRow[] {
  const by = new Map<string, { views: number | null; score: number | null; outlier: boolean }[]>();
  for (const p of posts) by.set(p.key, [...(by.get(p.key) ?? []), { views: p.views, score: p.score ?? null, outlier: Boolean(p.outlier) }]);
  return [...by.entries()]
    .map(([key, xs]) => ({
      key,
      posts: xs.length,
      totalViews: xs.reduce<number>((s, x) => s + (x.views ?? 0), 0),
      medianViews: medianOf(xs.map((x) => x.views)),
      medianScore: medianReal(xs.map((x) => x.score)),
      outliers: xs.filter((x) => x.outlier).length,
    }))
    .sort((a, b) => b.totalViews - a.totalViews || b.posts - a.posts || a.key.localeCompare(b.key));
}

/** Enough posts to say anything about a template, and where "works" and "weak" start. */
export const VERDICT_MIN_POSTS = 3;
export const WORKS_SCORE = 1.5;
export const WEAK_SCORE = 0.6;

/** A template's verdict from its posts: works (median ≥ ×1.5), weak (< ×0.6), or none yet (fewer than 3 posts with a score). */
export function verdictOf(scores: (number | null)[]): 'works' | 'weak' | null {
  const real = scores.filter((x): x is number => x != null);
  if (real.length < VERDICT_MIN_POSTS) return null;
  const m = medianReal(real)!;
  return m >= WORKS_SCORE ? 'works' : m < WEAK_SCORE ? 'weak' : null;
}

/** What a linked post was made as: Social clone, UGC, VSL (script), or an Edit video upload. */
export function adKindOf(projectAdKind: string | null, voiceId: string | null): string {
  if (projectAdKind === 'social') return 'Social';
  if (projectAdKind === 'ugc') return 'UGC';
  if (projectAdKind === 'vsl') return 'VSL';
  if (voiceId === 'upload') return 'Edit video';
  return 'VSL (script)';
}
