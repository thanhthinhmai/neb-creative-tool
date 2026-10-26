/**
 * Client-safe AI Copywriter constants.
 *
 * Deliberately its own module with ZERO imports. The composer needs the model
 * list, and importing it from `agent.ts` dragged the whole server chain —
 * agent → tools → db → `pg` → node:dns — into the browser bundle, which
 * TypeScript is perfectly happy with and the bundler is not.
 *
 * Sonnet is the default: it writes copy as well as Opus for this work, and on
 * the Claude plan every turn counts against the same windows the video
 * pipeline uses — Opus would eat the weekly Opus window.
 */
export const FLO_MODELS = [
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', context: '1M' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', context: '1M' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', context: '200K' },
] as const;

export const DEFAULT_MODEL: string = FLO_MODELS[0].id;

/** Conversations started on older models keep working on today's equivalent. */
const LEGACY: Record<string, string> = {
  'claude-opus-5': 'claude-opus-5-5',
  'claude-sonnet-5': 'claude-sonnet-5-5',
  'claude-haiku-4-5': 'claude-haiku-5-5',
};

/** A model id this app sends: today's list, or an older id mapped onto it; else the default. */
export function normaliseModel(id: unknown): string {
  const s = String(id ?? '');
  if (FLO_MODELS.some((m) => m.id === s)) return s;
  return LEGACY[s] ?? DEFAULT_MODEL;
}

export function isSupportedModel(id: string): boolean {
  return FLO_MODELS.some((m) => m.id === id) || id in LEGACY;
}

/** Haiku takes no adaptive thinking; the others do. */
export function thinksAdaptively(model: string): boolean {
  return !/haiku/i.test(model);
}
