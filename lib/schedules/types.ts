import { PLATFORMS, type Platform } from '../channels/platform';
import type { ScheduleKind } from '../db/schema';

/**
 * What each kind of schedule does (the `config` column), checked when saved.
 *   scan            scan channels: all, ours or competitors', some platforms or some channels;
 *                   and search the Trends keywords when ticked
 *   batch           a batch from one template: the next products of a list, in turn
 *   clone_outliers  competitors' new outliers, and videos the Trends keywords found, cloned for our products
 * The batch and the clones stop at each video's frame review, like any batch, unless Autopilot
 * (Settings › QC & auto-fix) approves frames that all pass QC.
 */

export const KIND_LABEL: Record<ScheduleKind, string> = { scan: 'Scan channels', batch: 'Batch from a template', clone_outliers: 'Clone new outliers' };
export const SCHEDULE_KINDS: ScheduleKind[] = ['scan', 'batch', 'clone_outliers'];

export interface Product {
  /** Picked from the product library (/products): its current name, link, facts and tags are used. */
  productId?: string;
  productName: string;
  /** The product's page (Etsy, Shopify, any page): its photos and facts are read from it. */
  link: string;
}

/** Videos kept ready to clone on Trends when nobody chose a number; at most READY_MAX. */
export const READY_DEFAULT = 5;
export const READY_MAX = 12;

export interface ScanConfig {
  scope: 'all' | 'own' | 'competitor';
  /** None = every platform. */
  platforms: Platform[];
  /** Some channels only; none = by scope and platforms. */
  channelIds: string[];
  /** Also search the keywords followed on Trends (ScrapeCreators credits). */
  terms: boolean;
  /** With terms: videos kept ready to clone on Trends, each seen whole by Claude first (lib/sales/watch.ts). 0 = none, and none are watched. */
  ready: number;
}

/** Limits a batch or a clone schedule keeps to (null = none). */
export interface Limits {
  /** At most this many videos a day (the schedule's time zone). */
  maxPerDay: number | null;
  /** At most this many videos in any 7 days. */
  maxPerWeek: number | null;
  /** Hold back while this many of its videos still wait for their frame review. */
  maxWaiting: number | null;
}

export interface BatchConfig extends Limits {
  templateId: string;
  products: Product[];
  /** Products per run, taken in turn from the list (1–10). */
  perRun: number;
  /** Our channels each video is meant for. */
  channelIds: string[];
  adKind: 'social' | 'ugc' | 'vsl' | null;
}

export interface CloneConfig extends Limits {
  /** Take competitors' outliers (on unless turned off). */
  fromChannels: boolean;
  /** Competitor channels to take from; none = every competitor. */
  sourceIds: string[];
  /** Take videos the Trends keywords found (×median of their search). */
  fromTerms: boolean;
  /** Keywords to take from; none = every keyword. */
  termIds: string[];
  /** At least this many times the channel's median (≥ 1.5). */
  minScore: number;
  /** Posted in the last N days (1–60). */
  withinDays: number;
  /** Outliers per run (1–5): offered for a pick, or cloned. */
  perRun: number;
  /** Offer the outliers found for a person to pick a product and clone (true), or clone them at once (false). */
  pick: boolean;
  /** The products to clone them for, one per clone, in turn. */
  products: Product[];
  /** tags: a product whose library tags appear in the video's title first, then in turn; turn: in turn only. */
  match: 'tags' | 'turn';
  /** Our channels each video is meant for. */
  channelIds: string[];
  adKind: 'social' | 'ugc' | 'vsl' | null;
  /** Scan those competitors (and search those keywords) first, for the newest numbers. */
  scanFirst: boolean;
}

export type ScheduleConfig = ScanConfig | BatchConfig | CloneConfig;

/** null, or a whole number from 1 to `hi`. */
const limit = (x: unknown, hi: number, what: string, dflt: number | null = null): number | null => {
  if (x === undefined) return dflt;
  if (x === null || x === '' || x === 0 || x === '0') return null;
  const n = Number(x);
  if (!Number.isInteger(n) || n < 1 || n > hi) throw new Error(`${what}: a whole number from 1 to ${hi}, or empty for no limit.`);
  return n;
};
const limits = (r: Record<string, unknown>): Limits => ({
  maxPerDay: limit(r.maxPerDay, 100, 'Videos a day at most'),
  maxPerWeek: limit(r.maxPerWeek, 500, 'Videos a week at most'),
  maxWaiting: limit(r.maxWaiting, 100, 'Hold back while videos wait', 5),
});

const ids = (x: unknown): string[] => [...new Set((Array.isArray(x) ? x : []).map(String).filter((s) => /^[0-9a-f-]{36}$/i.test(s)))];
const adKind = (x: unknown) => (['social', 'ugc', 'vsl'] as const).find((k) => k === x) ?? null;
const intIn = (x: unknown, lo: number, hi: number, dflt: number, what: string) => {
  if (x === undefined || x === null || x === '') return dflt;
  const n = Number(x);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${what}: a number from ${lo} to ${hi}.`);
  return Math.round(n);
};

function products(x: unknown, need: boolean): Product[] {
  const list = (Array.isArray(x) ? x : []).map((p) => {
    const id = String((p as Product)?.productId ?? '');
    return {
      ...(/^[0-9a-f-]{36}$/i.test(id) ? { productId: id } : {}),
      productName: String((p as Product)?.productName ?? '').trim().slice(0, 200),
      link: String((p as Product)?.link ?? '').trim(),
    };
  });
  const kept = list.filter((p) => p.productName || p.link);
  for (const [i, p] of kept.entries()) {
    if (!/^https?:\/\/\S+\.\S+/.test(p.link)) throw new Error(`Product ${i + 1}${p.productName ? ` (${p.productName})` : ''}: paste its page link (https://…), where its photos are read from.`);
  }
  if (need && !kept.length) throw new Error('Add at least one product: its name and the link to its page.');
  if (kept.length > 100) throw new Error('At most 100 products.');
  return kept;
}

/** A config as given → a clean one for its kind; throws with a message for the person. */
export function cleanConfig(kind: ScheduleKind, raw: unknown): ScheduleConfig {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (kind === 'scan') {
    const scope = (['all', 'own', 'competitor'] as const).find((s) => s === r.scope) ?? 'all';
    const platforms = [...new Set((Array.isArray(r.platforms) ? r.platforms : []).filter((p): p is Platform => PLATFORMS.includes(p as Platform)))];
    return { scope, platforms, channelIds: ids(r.channelIds), terms: r.terms === true, ready: intIn(r.ready, 0, READY_MAX, READY_DEFAULT, 'Videos kept ready to clone') };
  }
  if (kind === 'batch') {
    const templateId = String(r.templateId ?? '');
    if (!/^[0-9a-f-]{36}$/i.test(templateId)) throw new Error('Pick the template to make the videos from.');
    return { templateId, products: products(r.products, true), perRun: intIn(r.perRun, 1, 10, 1, 'Videos per run'), channelIds: ids(r.channelIds), adKind: adKind(r.adKind), ...limits(r) };
  }
  const minScore = r.minScore === undefined || r.minScore === '' ? 3 : Number(r.minScore);
  if (!Number.isFinite(minScore) || minScore < 1.5 || minScore > 100) throw new Error('Outlier at least: from ×1.5 to ×100 the channel’s median.');
  // Saved before keywords: competitors only.
  const fromChannels = r.fromChannels !== false;
  const fromTerms = r.fromTerms === true;
  if (!fromChannels && !fromTerms) throw new Error('Take outliers from competitors, from keywords, or both.');
  return {
    fromChannels,
    sourceIds: ids(r.sourceIds),
    fromTerms,
    termIds: ids(r.termIds),
    minScore: Math.round(minScore * 10) / 10,
    withinDays: intIn(r.withinDays, 1, 60, 7, 'Posted in the last days'),
    perRun: intIn(r.perRun, 1, 5, 1, 'Outliers per run'),
    pick: r.pick !== false,
    products: products(r.products, true),
    match: r.match === 'turn' ? 'turn' : 'tags',
    channelIds: ids(r.channelIds),
    adKind: adKind(r.adKind),
    scanFirst: r.scanFirst === true,
    ...limits(r),
  };
}

/** The next `n` products from the list, starting at `next` (wrapping around); and where the next run starts. Pure. */
export function inTurn<P>(list: P[], next: number, n: number): { picked: P[]; next: number } {
  if (!list.length) return { picked: [], next: 0 };
  const start = ((next % list.length) + list.length) % list.length;
  const picked = Array.from({ length: n }, (_, i) => list[(start + i) % list.length]);
  return { picked, next: (start + n) % list.length };
}
