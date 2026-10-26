/**
 * Meta results for static ads, from an Ads Manager export (CSV): the ad name
 * and its delivery — impressions, clicks, CTR, spend, results, cost per
 * result. Rows are matched to ads by name; the rest are offered to match by
 * hand. Several rows for one ad (one per size or placement) are added up.
 */

export interface Stats {
  impressions?: number;
  clicks?: number;
  ctr?: number;
  spend?: number;
  results?: number;
  costPerResult?: number;
}
export interface Row extends Stats {
  adName: string;
}

/** CSV with quoted fields (commas and quotes inside), a BOM, and CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',' || c === ';' || c === '\t') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

const num = (v: string | undefined) => {
  if (v == null) return undefined;
  const n = Number(v.replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) && v.trim() !== '' ? n : undefined;
};

/** Ads Manager's columns, whichever language-neutral names the export used. */
export function readExport(text: string): Row[] {
  const [head, ...body] = parseCsv(text);
  if (!head) return [];
  const find = (...tests: RegExp[]) => head.findIndex((h) => tests.some((t) => t.test(h.trim())));
  const col = {
    name: find(/^ad name$/i, /^ad$/i, /ad name/i),
    impressions: find(/^impressions$/i),
    clicks: find(/^link clicks$/i, /^clicks \(all\)$/i, /^clicks$/i),
    ctr: find(/^ctr \(link click-through rate\)$/i, /^ctr \(all\)$/i, /^ctr/i),
    spend: find(/^amount spent/i, /^spend/i),
    results: find(/^results$/i),
    cpr: find(/^cost per result/i),
  };
  if (col.name < 0) throw new Error('No "Ad name" column — export from Ads Manager at the Ads level.');
  return body
    .map((r) => ({
      adName: (r[col.name] ?? '').trim(),
      impressions: num(r[col.impressions]),
      clicks: num(r[col.clicks]),
      ctr: num(r[col.ctr]),
      spend: num(r[col.spend]),
      results: num(r[col.results]),
      costPerResult: num(r[col.cpr]),
    }))
    .filter((r) => r.adName && !/^total/i.test(r.adName));
}

// Accents folded first ("Áo thun" → "aothun"), so Vietnamese names still match.
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\.(png|jpe?g)$/i, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, '');

/**
 * The ad a row is for: the ad's id (the first 8 characters are in every
 * downloaded file's name, so an ad named after its file matches exactly),
 * else its name contained in the row's (or the reverse).
 */
export function matchAd<T extends { id: string; name: string }>(row: Row, ads: T[]): T | null {
  const r = norm(row.adName);
  if (!r) return null;
  const byId = ads.find((a) => r.includes(a.id.slice(0, 8).toLowerCase()));
  if (byId) return byId;
  const hits = ads.filter((a) => {
    const n = norm(a.name);
    return (n.length >= 6 && (r.includes(n) || n.includes(r))) || r.includes(a.id.slice(0, 8).toLowerCase());
  });
  // The longest name that fits is the most specific ("… · V2" over "…").
  return hits.sort((a, b) => norm(b.name).length - norm(a.name).length)[0] ?? null;
}

/** Rows of one ad added up, CTR and cost per result worked out again from the totals. */
export function combine(rows: Stats[]): Stats {
  const sum = (k: keyof Stats) => (rows.some((r) => r[k] != null) ? rows.reduce((n, r) => n + (r[k] ?? 0), 0) : undefined);
  const impressions = sum('impressions');
  const clicks = sum('clicks');
  const spend = sum('spend');
  const results = sum('results');
  return {
    impressions,
    clicks,
    spend: spend != null ? +spend.toFixed(2) : undefined,
    results,
    ctr: impressions && clicks != null ? +((clicks / impressions) * 100).toFixed(2) : rows.length === 1 ? rows[0].ctr : undefined,
    costPerResult: spend != null && results ? +(spend / results).toFixed(2) : rows.length === 1 ? rows[0].costPerResult : undefined,
  };
}
