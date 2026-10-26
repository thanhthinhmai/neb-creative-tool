/**
 * The language an ad's words are written in. English unless set; the design,
 * headline and copy prompts write in it, and QC checks it.
 */
export const LANGUAGES = [
  { id: 'en', name: 'English' },
  { id: 'vi', name: 'Vietnamese' },
  { id: 'es', name: 'Spanish' },
  { id: 'fr', name: 'French' },
  { id: 'de', name: 'German' },
  { id: 'pt', name: 'Portuguese' },
  { id: 'ja', name: 'Japanese' },
  { id: 'th', name: 'Thai' },
  { id: 'id', name: 'Indonesian' },
] as const;

export type LanguageId = (typeof LANGUAGES)[number]['id'];

export function isLanguage(v: unknown): v is LanguageId {
  return typeof v === 'string' && LANGUAGES.some((l) => l.id === v);
}

export function languageName(id: string | null | undefined): string {
  return LANGUAGES.find((l) => l.id === id)?.name ?? 'English';
}

/** The line added to a writing prompt; empty for English (the prompts are written in it). */
export function writeIn(id: string | null | undefined): string {
  const name = languageName(id);
  if (name === 'English') return '';
  return `\n\nLANGUAGE: write every word of the ad (headline, subhead, footer, button, bullets, table, labels) in ${name}, with correct accents/diacritics, natural for that market. Product names and brand names stay as they are. The website line stays as the domain.`;
}
