/**
 * Flow refuses a video prompt that names a real person ("might violate our
 * policies about generating prominent people"), and a jersey's player name is
 * one: VALENZUELA in a motion prompt was refused four times in one clone. The
 * frame still shows the name — Veo keeps what it sees — so the words only need
 * to point at it ("the name on the back").
 */

/** Flow's refusal for a named person. Refunded by Flow; worth one try without names. */
export const PROMINENT_PEOPLE = /prominent people/i;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The prompt with every given name (case-insensitive, whole word, with its quotes) replaced. */
export function withoutNames(prompt: string, names: readonly string[]): string {
  let out = prompt;
  for (const name of names.map((n) => n.trim()).filter((n) => n.length >= 3)) {
    out = out.replace(new RegExp(`["'“‘]?\\b${escape(name)}\\b["'”’]?`, 'gi'), 'the name');
  }
  return out;
}

/** Short words in capitals that are not names: leagues, teams' initials, sizes. */
const NOT_NAMES = new Set(['MLB', 'NFL', 'NBA', 'NHL', 'NCAA', 'USA', 'LA', 'NY', 'SF', 'MVP', 'XL', 'XXL', 'DÍA', 'DIA', 'DE', 'LOS', 'THE']);

/**
 * After a refusal: every quoted word and every word in capitals goes, since
 * the name in it could not be told apart. Numbers stay ("34").
 */
export function withoutAnyName(prompt: string): string {
  return prompt
    .replace(/["“'‘]([^"”'’]*[A-Za-zÀ-ÿ][^"”'’]*)["”'’]/g, (m, inner: string) => (/^[\d\s#]+$/.test(inner) ? m : 'the lettering'))
    .replace(/\b[A-ZÀ-Þ]{3,}(?:\s+[A-ZÀ-Þ]{3,})*\b/g, (w) => (w.split(/\s+/).every((x) => NOT_NAMES.has(x)) ? w : 'the lettering'));
}

/**
 * Names to keep out of a Social shot's motion: the player name a jersey's
 * facts quote in capitals ("VALENZUELA") and the one in its product name
 * ("… (Valenzuela 34, white)").
 */
export function namesFrom(...texts: (string | null | undefined)[]): string[] {
  const found = new Set<string>();
  for (const t of texts) {
    if (!t) continue;
    // One word only: a quoted phrase in capitals is a patch ("DÍA DE LOS DODGERS"), not a person.
    for (const m of t.matchAll(/["“']([A-ZÀ-Þ]{3,})["”']/g)) if (!NOT_NAMES.has(m[1])) found.add(m[1]);
    for (const m of t.matchAll(/\(([A-Z][a-zà-ÿ]+(?:\s+[A-Z][a-zà-ÿ]+)?)\s+#?\d{1,2}\b/g)) found.add(m[1]);
  }
  return [...found];
}
