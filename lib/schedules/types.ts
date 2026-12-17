import { PLATFORMS, type Platform } from '../channels/platform';
import type { ScheduleKind } from '../db/schema';

/**
 * What each kind of schedule does (the `config` column), checked when saved.
 *   scan            scan channels: all, ours or competitors', some platforms or some channels
 *   batch           a batch from one template: the next products of a list, in turn
 *   clone_outliers  competitors' new outliers cloned for our products, in turn
 * The batch and the clones stop at each video's frame review, like any batch.
 */

export const KIND_LABEL: Record<ScheduleKind, string> = { scan: 'Scan channels', batch: 'Batch from a template', clone_outliers: 'Clone new outliers' };
export const SCHEDULE_KINDS: ScheduleKind[] = ['scan', 'batch', 'clone_outliers'];

export interface Product {
  productName: string;
  /** The product's page (Etsy, Shopify, any page): its photos and facts are read from it. */
  link: string;
}

export interface ScanConfig {
  scope: 'all' | 'own' | 'competitor';
  /** None = every platform. */
  platforms: Platform[];
  /** Some channels only; none = by scope and platforms. */
  channelIds: string[];
}

export interface BatchConfig {
  templateId: string;
  products: Product[];
  /** Products per run, taken in turn from the list (1–10). */
  perRun: number;
  /** Our channels each video is meant for. */
  channelIds: string[];
  adKind: 'social' | 'ugc' | 'vsl' | null;
}

export interface CloneConfig {
  /** Competitor channels to take from; none = every competitor. */
  sourceIds: string[];
  /** At least this many times the channel's median (≥ 1.5). */
  minScore: number;
  /** Posted in the last N days (1–60). */
  withinDays: number;
  /** Clones per run (1–5). */
  perRun: number;
  /** The products to clone them for, one per clone, in turn. */
  products: Product[];
  /** Our channels each video is meant for. */
  channelIds: string[];
  adKind: 'social' | 'ugc' | 'vsl' | null;
  /** Scan those competitors first, for the newest numbers. */
  scanFirst: boolean;
}

export type ScheduleConfig = ScanConfig | BatchConfig | CloneConfig;

const ids = (x: unknown): string[] => [...new Set((Array.isArray(x) ? x : []).map(String).filter((s) => /^[0-9a-f-]{36}$/i.test(s)))];
const adKind = (x: unknown) => (['social', 'ugc', 'vsl'] as const).find((k) => k === x) ?? null;
const intIn = (x: unknown, lo: number, hi: number, dflt: number, what: string) => {
  if (x === undefined || x === null || x === '') return dflt;
  const n = Number(x);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${what}: a number from ${lo} to ${hi}.`);
  return Math.round(n);
};

function products(x: unknown, need: boolean): Product[] {
  const list = (Array.isArray(x) ? x : []).map((p) => ({ productName: String((p as Product)?.productName ?? '').trim().slice(0, 200), link: String((p as Product)?.link ?? '').trim() }));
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
    return { scope, platforms, channelIds: ids(r.channelIds) };
  }
  if (kind === 'batch') {
    const templateId = String(r.templateId ?? '');
    if (!/^[0-9a-f-]{36}$/i.test(templateId)) throw new Error('Pick the template to make the videos from.');
    return { templateId, products: products(r.products, true), perRun: intIn(r.perRun, 1, 10, 1, 'Videos per run'), channelIds: ids(r.channelIds), adKind: adKind(r.adKind) };
  }
  const minScore = r.minScore === undefined || r.minScore === '' ? 3 : Number(r.minScore);
  if (!Number.isFinite(minScore) || minScore < 1.5 || minScore > 100) throw new Error('Outlier at least: from ×1.5 to ×100 the channel’s median.');
  return {
    sourceIds: ids(r.sourceIds),
    minScore: Math.round(minScore * 10) / 10,
    withinDays: intIn(r.withinDays, 1, 60, 7, 'Posted in the last days'),
    perRun: intIn(r.perRun, 1, 5, 1, 'Clones per run'),
    products: products(r.products, true),
    channelIds: ids(r.channelIds),
    adKind: adKind(r.adKind),
    scanFirst: r.scanFirst === true,
  };
}

/** The next `n` products from the list, starting at `next` (wrapping around); and where the next run starts. Pure. */
export function inTurn(list: Product[], next: number, n: number): { picked: Product[]; next: number } {
  if (!list.length) return { picked: [], next: 0 };
  const start = ((next % list.length) + list.length) % list.length;
  const picked = Array.from({ length: n }, (_, i) => list[(start + i) % list.length]);
  return { picked, next: (start + n) % list.length };
}
