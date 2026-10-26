import { PACED_KINDS, readSettings, writeSettings, type PacedKind } from './pacing';

/**
 * The order accounts of one kind are tried in (Google Flow, ChatGPT ·
 * browser, ChatGPT · direct, Claude · plan). "auto" is each kind's own rule
 * (Flow: most credits left; ChatGPT · direct and Claude: least used); "manual"
 * is the user's order — those accounts first, in that order, then any not in
 * it, in the auto order. Health and pace still apply on top: an account that
 * is off, signed out, resting or at its pace is skipped wherever it stands.
 * Kept in account-settings.json with the pacing.
 */

export type PriorityMode = 'auto' | 'manual';

export interface Priority {
  mode: PriorityMode;
  order: string[];
}

export function prioritySettings(): Record<PacedKind, Priority> {
  const saved = readSettings().priority ?? {};
  return Object.fromEntries(PACED_KINDS.map((k) => [k, { mode: saved[k]?.mode === 'manual' ? 'manual' : 'auto', order: saved[k]?.order ?? [] }])) as Record<
    PacedKind,
    Priority
  >;
}

/** Save a kind's mode and the whole order at once (never a single move: two quick moves must not undo each other). */
export function savePriority(kind: PacedKind, p: { mode?: PriorityMode; order?: string[] }): Priority {
  const all = readSettings();
  const now = prioritySettings()[kind];
  const order = p.order ? [...new Set(p.order.filter((x) => typeof x === 'string' && x.length < 80))] : now.order;
  const next: Priority = { mode: p.mode === 'manual' || p.mode === 'auto' ? p.mode : now.mode, order };
  all.priority = { ...(all.priority ?? {}), [kind]: next };
  writeSettings(all);
  return next;
}

/**
 * `items` in the order to try them: unchanged in auto mode (they come in the
 * auto order); in manual mode the user's order first, the rest after in the
 * order they came. Never throws.
 */
export function applyPriority<T>(kind: PacedKind, items: T[], idOf: (item: T) => string): T[] {
  let p: Priority;
  try {
    p = prioritySettings()[kind];
  } catch {
    return items;
  }
  if (p.mode !== 'manual' || !p.order.length) return items;
  const rank = new Map(p.order.map((id, i) => [id, i]));
  return items
    .map((item, i) => ({ item, i, r: rank.get(idOf(item)) ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.item);
}
