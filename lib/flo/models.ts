/**
 * Client-safe AI Copywriter constants.
 *
 * Deliberately its own module with ZERO imports. The composer needs the model
 * list, and importing it from `agent.ts` dragged the whole server chain —
 * agent → tools → db → `pg` → node:dns — into the browser bundle, which
 * TypeScript is perfectly happy with and the bundler is not.
 *
 * Opus 5.5 is the default everywhere. Settings › General chooses the model
 * for new chats (CHAT_MODEL) and for the video pipeline (CLAUDE_MODEL); on the
 * Claude plan, Opus turns count against the weekly Opus window — pick Sonnet
 * there to spare it.
 */
export const FLO_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', context: '1M' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', context: '1M' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', context: '200K' },
] as const;

export const DEFAULT_MODEL: string = FLO_MODELS[0].id;

/** Conversations started on older models keep working on today's equivalent. */
const LEGACY: Record<string, string> = {
  'claude-opus-5': 'claude-opus-5-5',
  'claude-sonnet-5': 'claude-sonnet-5-5',
  'claude-haiku-4-5': 'claude-haiku-5-5',
};

/** A model id this app sends: today's list, or an older id mapped onto it; else `fallback` (the default). */
export function normaliseModel(id: unknown, fallback: string = DEFAULT_MODEL): string {
  const s = String(id ?? '');
  if (FLO_MODELS.some((m) => m.id === s)) return s;
  return LEGACY[s] ?? (FLO_MODELS.some((m) => m.id === fallback) ? fallback : DEFAULT_MODEL);
}

export function isSupportedModel(id: string): boolean {
  return FLO_MODELS.some((m) => m.id === id) || id in LEGACY;
}

/** Haiku takes no adaptive thinking; the others do. */
export function thinksAdaptively(model: string): boolean {
  return !/haiku/i.test(model);
}
