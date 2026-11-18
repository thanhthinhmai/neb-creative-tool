import { readSettings, writeSettings } from './pacing';

/**
 * How many jobs run at the same time (Settings › Pacing › At the same time).
 * Read on every use, so the app and the worker pick a change up without a restart.
 *
 *   flowSlots   clips at once on ONE Flow account, by Flow's own calls (lib/browser/flow.ts).
 *               Up to 5 (the owner's limit, 2026-11-17); 2 by default.
 *   runVideos   clips a run starts at once in its first pass (lib/queue/orchestrator.ts);
 *               each vendor still holds its own limit (flowSlots, one window for ChatGPT/Grok).
 *   workerJobs  jobs the worker runs at once — remakes from the auto-fix, the QC agent and the
 *               editor (scripts/worker.ts); two jobs of one shot never run together.
 *
 * The value set on the page wins; else the environment (FLOW_SLOTS, VIDEO_CONCURRENCY,
 * WORKER_JOBS in .env.local); else the default.
 */

export type AtOnceKey = 'flowSlots' | 'runVideos' | 'workerJobs';

export const AT_ONCE: Record<AtOnceKey, { env: string; fallback: number; min: number; max: number; label: string; about: string }> = {
  flowSlots: {
    env: 'FLOW_SLOTS',
    // 2 by default (the owner's call, 2026-11-18): raise it on the page once an account has run clean.
    fallback: 2,
    min: 1,
    max: 5,
    label: 'Clips at once per Flow account',
    about: 'How many clips one Google Flow account makes at the same time. More finishes sooner; Google may flag a busy account.',
  },
  runVideos: {
    env: 'VIDEO_CONCURRENCY',
    fallback: 6,
    min: 1,
    max: 12,
    label: 'Clips a run starts at once',
    about: 'When a video is first made, how many of its clips are sent at the same time (each account still keeps its own limit).',
  },
  workerJobs: {
    env: 'WORKER_JOBS',
    fallback: 4,
    min: 1,
    max: 8,
    label: 'Remakes at once',
    about: 'How many remakes (auto-fix, QC agent, Regenerate) the worker runs at the same time. Two remakes of one shot never run together.',
  },
};

export const AT_ONCE_KEYS = Object.keys(AT_ONCE) as AtOnceKey[];

const clamp = (key: AtOnceKey, n: unknown): number | null => {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return null;
  return Math.min(AT_ONCE[key].max, Math.max(AT_ONCE[key].min, v));
};

/** One value in force, and where it comes from. */
export function atOnceSource(key: AtOnceKey): { value: number; source: 'here' | 'env' | 'default'; envValue: number | null } {
  const def = AT_ONCE[key];
  const envValue = process.env[def.env] ? clamp(key, process.env[def.env]) : null;
  let here: number | null = null;
  try {
    here = clamp(key, readSettings().atOnce?.[key]);
  } catch {
    here = null; // unreadable for a moment: the environment decides
  }
  if (here !== null) return { value: here, source: 'here', envValue };
  if (envValue !== null) return { value: envValue, source: 'env', envValue };
  return { value: def.fallback, source: 'default', envValue: null };
}

export function atOnce(key: AtOnceKey): number {
  return atOnceSource(key).value;
}

/** Set values on the page (null: back to .env.local / the default). */
export function saveAtOnce(values: Partial<Record<AtOnceKey, number | null>>): void {
  const all = readSettings();
  const next = { ...(all.atOnce ?? {}) };
  for (const key of AT_ONCE_KEYS) {
    if (!(key in values)) continue;
    const v = values[key];
    if (v === null) delete next[key];
    else {
      const c = clamp(key, v);
      if (c === null) throw new Error(`${AT_ONCE[key].label}: a number from ${AT_ONCE[key].min} to ${AT_ONCE[key].max}.`);
      next[key] = c;
    }
  }
  writeSettings({ ...all, atOnce: next });
}
