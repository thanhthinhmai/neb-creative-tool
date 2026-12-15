import { median, scoreOf } from '../social/discover';

/**
 * The arithmetic of /channels, kept pure for scripts/check-channels.ts:
 * scores against the channel's usual video, one stats row per video per day,
 * and merging the lists a scan reads.
 */

/** The median is taken over a channel's latest videos: what its audience does now, not years ago. */
export const MEDIAN_WINDOW = 40;

export interface ScoreRow {
  id: string;
  views: number | null;
  /** When it was published (or first seen): which videos are the latest. */
  at: Date;
}

/** Every video's ×median score and outlier flag, against the median views of the latest MEDIAN_WINDOW. */
export function rescore(rows: ScoreRow[], window: number = MEDIAN_WINDOW): { medianViews: number | null; scores: Map<string, { score: number | null; outlier: boolean }> } {
  const latest = [...rows].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, window);
  const med = median(latest.map((r) => r.views).filter((v): v is number => v != null && v >= 0));
  const scores = new Map(rows.map((r) => [r.id, scoreOf(r.views, med)]));
  return { medianViews: med == null ? null : Math.round(med), scores };
}

export interface Numbers {
  views: number | null;
  likes: number | null;
  comments: number | null;
}

/** Same calendar day on the server's clock (the day the stats row stands for). */
export function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * What to write for a video's numbers now, given its latest stats row: today's
 * row is updated (a number not read this time keeps today's), another day gets
 * a new row, and no numbers at all write nothing.
 */
export function planStat(
  last: ({ id: string; at: Date } & Numbers) | null,
  n: Partial<Numbers>,
  now: Date,
): { action: 'update'; id: string; values: Numbers & { at: Date } } | { action: 'insert'; values: Numbers & { at: Date } } | null {
  const views = n.views ?? null;
  const likes = n.likes ?? null;
  const comments = n.comments ?? null;
  if (views == null && likes == null && comments == null) return null;
  if (last && sameDay(last.at, now)) {
    return { action: 'update', id: last.id, values: { at: now, views: views ?? last.views, likes: likes ?? last.likes, comments: comments ?? last.comments } };
  }
  return { action: 'insert', values: { at: now, views, likes, comments } };
}

/** Lists merged by id: the first list's copy wins, later lists only fill what it lacks. */
export function mergeById<T extends { platformId: string }>(lists: T[][]): T[] {
  const out = new Map<string, T>();
  for (const list of lists)
    for (const v of list) {
      const had = out.get(v.platformId);
      if (!had) out.set(v.platformId, v);
      else out.set(v.platformId, fillNulls(had, v));
    }
  return [...out.values()];
}

/** `a` with its null fields taken from `b`. */
export function fillNulls<T extends object>(a: T, b: Partial<T>): T {
  const out = { ...a } as Record<string, unknown>;
  for (const [k, v] of Object.entries(b)) if ((out[k] == null || out[k] === '') && v != null && v !== '') out[k] = v;
  return out as T;
}

/** Newest first; videos without a date keep their listed order after the dated ones. */
export function newestFirst<T extends { publishedAt: Date | null }>(xs: T[]): T[] {
  return xs
    .map((x, i) => ({ x, i }))
    .sort((a, b) => {
      const ta = a.x.publishedAt?.getTime();
      const tb = b.x.publishedAt?.getTime();
      if (ta != null && tb != null) return tb - ta || a.i - b.i;
      if (ta != null) return -1;
      if (tb != null) return 1;
      return a.i - b.i;
    })
    .map((p) => p.x);
}

/** Channels the schedule scans next: never scanned first, then the oldest scan past `everyMs`. */
export function dueForScan<T extends { lastScanAt: Date | null }>(list: T[], now: Date, everyMs: number, limit: number): T[] {
  return list
    .filter((c) => !c.lastScanAt || now.getTime() - c.lastScanAt.getTime() >= everyMs)
    .sort((a, b) => (a.lastScanAt?.getTime() ?? 0) - (b.lastScanAt?.getTime() ?? 0))
    .slice(0, limit);
}
