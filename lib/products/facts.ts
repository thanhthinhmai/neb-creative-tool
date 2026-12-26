/**
 * Facts of a library product, corrected on one of its videos (no imports: the checks run it alone).
 * A video's facts also hold what its page said, so only the lines that were changed go back to the
 * product: a line taken away leaves it, a new one is added.
 */

export const MAX_FACTS = 4000;

const lines = (t: string) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const key = (l: string) => l.replace(/\s+/g, ' ').toLowerCase();

export function carryFacts(product: string, before: string, after: string): string {
  const was = new Set(lines(before).map(key));
  const now = new Set(lines(after).map(key));
  const kept = lines(product).filter((l) => now.has(key(l)) || !was.has(key(l)));
  const have = new Set(kept.map(key));
  for (const l of lines(after)) {
    if (was.has(key(l)) || have.has(key(l))) continue;
    kept.push(l);
    have.add(key(l));
  }
  return kept.join('\n');
}

/** The facts as a request to Claude carries them; '' when there are none. */
export const factsBlock = (facts?: string | null): string =>
  facts?.trim() ? `PRODUCT FACTS (confirmed by the user, true even where the photos do not show it; where two lines disagree, the first one holds):\n${facts.trim()}` : '';
