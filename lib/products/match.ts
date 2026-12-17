/**
 * Which product a competitor's video is cloned for (pure; scripts/check-schedules.ts
 * checks it): a product whose tags appear in the video's title (case and accents
 * ignored, whole words: "dodgers" matches "Dodgers jersey" but not "dodgersfan")
 * wins; most tags found first, then the one nearest in turn. A video no tag
 * matches takes the next product in turn.
 */

export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The tags (as written) found in `text`. */
export function tagHits(text: string, tags: string[] | undefined): string[] {
  const t = fold(text);
  return (tags ?? []).filter((tag) => {
    const f = fold(tag).trim();
    return f && new RegExp(`(?<![\\p{L}\\p{N}])${escape(f).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'u').test(t);
  });
}

/** The product for one video: its index in `list`, the tags that picked it (none: in turn). */
export function matchProduct(text: string, list: { tags?: string[] }[], next: number): { index: number; tags: string[] } {
  const n = list.length;
  if (!n) return { index: 0, tags: [] };
  const start = ((next % n) + n) % n;
  let best: { index: number; tags: string[]; dist: number } | null = null;
  list.forEach((p, i) => {
    const hits = tagHits(text, p.tags);
    if (!hits.length) return;
    const dist = (i - start + n) % n;
    if (!best || hits.length > best.tags.length || (hits.length === best.tags.length && dist < best.dist)) best = { index: i, tags: hits, dist };
  });
  const b = best as { index: number; tags: string[] } | null;
  return b ? { index: b.index, tags: b.tags } : { index: start, tags: [] };
}

/**
 * Products for several videos in order. `byTags` false: each takes the next in turn.
 * The turn moves on past each product used when it was the one next in turn.
 */
export function assignProducts(texts: string[], list: { tags?: string[] }[], next: number, byTags: boolean): { picks: { index: number; tags: string[] }[]; next: number } {
  const n = list.length;
  let cur = n ? ((next % n) + n) % n : 0;
  const picks = texts.map((text) => {
    const m = byTags ? matchProduct(text, list, cur) : { index: cur, tags: [] };
    if (n && m.index === cur) cur = (cur + 1) % n;
    return m;
  });
  return { picks, next: cur };
}
