import { readyKept } from '../schedules/ready';
import { listTrends, type TrendItem } from '../trends/store';
import { salesView } from './store';
import { keywordIdeas, ourKindFirst, planner, readyPairs, worthCopying, type KeywordIdea, type ReadyPair } from './trends';

export interface TrendsSales {
  /** Ids of the videos that show a product and could be remade for ours, those of a kind that sells first. */
  worthCopying: string[];
  keywords: { ideas: KeywordIdea[]; stale: { id: string; term: string; orders: number }[] };
  /** Videos each with the best seller it suits, ready to clone. */
  pairs: ReadyPair[];
  /** Fewer pairs than are to be shown: the next videos in line may be watched. */
  pairsShort: boolean;
  /** Sales are read: Clone asks which best seller the video is for. */
  selling: boolean;
}

/** Pairs shown at a time. */
const SHOWN = 3;

/** What Trends takes from Best sellers (lib/sales/trends.ts does the matching). Reads the database only: no credit. */
export async function salesForTrends(brandId: string, items: TrendItem[], terms: { id: string; term: string }[]): Promise<TrendsSales> {
  const { rows } = await salesView(brandId, false);
  const p = planner(rows);
  const show = Math.min(SHOWN, await readyKept(brandId));
  const worth = ourKindFirst(worthCopying(items, p), rows, p);
  const pairs = show ? readyPairs(worth, rows, p, show) : [];
  return {
    worthCopying: worth.map((t) => t.id),
    pairs,
    pairsShort: pairs.length < show,
    keywords: rows.length ? keywordIdeas(rows, terms, p) : { ideas: [], stale: [] },
    selling: rows.some((r) => r.orders > 0),
  };
}

/** The pairs as Trends shows them first (last 7 days, 3× or more): what a daily search tells of. */
export async function pairsNow(brandId: string): Promise<ReadyPair[]> {
  return (await salesForTrends(brandId, await listTrends(brandId, { source: 'all', withinDays: 7, minScore: 3 }), [])).pairs;
}
