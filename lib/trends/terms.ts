import { median, scoreOf } from '../social/discover';

/**
 * The pure parts of Trends (lib/trends), checked by scripts/check-trends.ts:
 * a typed term made clean, where it is searched, and scores against the
 * median of its search.
 */

import { TREND_PLATFORMS, type TrendPlatform } from './platforms';

export { TREND_PLATFORMS, TREND_PLATFORM_LABEL, type TrendPlatform } from './platforms';

/** Terms a brand may follow: each costs credits at every search. */
export const MAX_TERMS = 30;
/** The median is taken over a term's latest results. */
export const TERM_MEDIAN_WINDOW = 60;

/**
 * A term as typed → the one stored: trimmed, single spaces, lower case;
 * "#Skin Care" → "#skincare" (a hashtag has no spaces). Throws with a message for the person.
 */
export function cleanTerm(raw: unknown): string {
  let t = String(raw ?? '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (t.startsWith('#')) t = `#${t.slice(1).replace(/[\s#]+/g, '')}`;
  if (!t || t === '#') throw new Error('Type a word or a #hashtag to follow.');
  if (Array.from(t).length > 80) throw new Error('At most 80 characters.');
  return t;
}

export const isHashtag = (term: string) => term.startsWith('#');

/** Platforms as given → the clean list (empty = all three). */
export function cleanPlatforms(raw: unknown): TrendPlatform[] {
  const list = (Array.isArray(raw) ? raw : []).filter((p): p is TrendPlatform => TREND_PLATFORMS.includes(p as TrendPlatform));
  const set = [...new Set(list)];
  return set.length === TREND_PLATFORMS.length ? [] : set;
}

/** Where a term is searched. */
export const platformsOf = (stored: string[]): TrendPlatform[] => (stored.length ? TREND_PLATFORMS.filter((p) => stored.includes(p)) : [...TREND_PLATFORMS]);

/** What a result is measured by: views; likes on Instagram, whose search gives no views. */
export const measureOf = (r: { platform: string; views: number | null; likes: number | null }): number | null => (r.platform === 'instagram' ? r.likes : r.views);

/**
 * Every result's ×median score, against the median of the term's latest
 * results on the same platform (a TikTok's views are not an Instagram's likes). Pure.
 */
export function scoreTerm(
  rows: {
    id: string;
    platform: string;
    views: number | null;
    likes: number | null;
    at: Date;
  }[],
  window = TERM_MEDIAN_WINDOW,
) {
  const scores = new Map<string, number | null>();
  const medians: Record<string, number | null> = {};
  for (const p of new Set(rows.map((r) => r.platform))) {
    const mine = rows.filter((r) => r.platform === p);
    const latest = [...mine].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, window);
    const med = median(latest.map(measureOf).filter((v): v is number => v != null && v >= 0));
    medians[p] = med == null ? null : Math.round(med);
    for (const r of mine) scores.set(r.id, scoreOf(measureOf(r), med).score);
  }
  return { medians, scores };
}

/** Terms due for a search: never searched first, then the oldest past `everyMs`. Pure. */
export function dueTerms<T extends { lastScanAt: Date | null }>(list: T[], now: Date, everyMs: number, limit: number): T[] {
  return list
    .filter((t) => !t.lastScanAt || now.getTime() - t.lastScanAt.getTime() >= everyMs)
    .sort((a, b) => (a.lastScanAt?.getTime() ?? 0) - (b.lastScanAt?.getTime() ?? 0))
    .slice(0, limit);
}
