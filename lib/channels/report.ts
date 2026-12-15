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
}

/** Posts grouped by a dimension (ad kind, template, product): count, total and median views, most viewed first. */
export function groupPosts(posts: { key: string; views: number | null }[]): GroupRow[] {
  const by = new Map<string, (number | null)[]>();
  for (const p of posts) by.set(p.key, [...(by.get(p.key) ?? []), p.views]);
  return [...by.entries()]
    .map(([key, views]) => ({ key, posts: views.length, totalViews: views.reduce<number>((s, x) => s + (x ?? 0), 0), medianViews: medianOf(views) }))
    .sort((a, b) => b.totalViews - a.totalViews || b.posts - a.posts || a.key.localeCompare(b.key));
}

/** What a linked post was made as: Social clone, UGC, VSL (script), or an Edit video upload. */
export function adKindOf(projectAdKind: string | null, voiceId: string | null): string {
  if (projectAdKind === 'social') return 'Social';
  if (projectAdKind === 'ugc') return 'UGC';
  if (projectAdKind === 'vsl') return 'VSL';
  if (voiceId === 'upload') return 'Edit video';
  return 'VSL (script)';
}
