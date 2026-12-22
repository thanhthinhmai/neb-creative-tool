import { readSettings, writeSettings } from './pacing';

/**
 * How many jobs run at the same time (Settings › Pacing › At the same time).
 * Read on every use, so the app and the worker pick a change up without a restart.
 *
 *   flowSlots   clips at once on ONE Flow account, by Flow's own calls (lib/browser/flow.ts).
 *               2 by default; any number the owner types (no cap since 2026-12-05 — above 5 Google may flag it).
 *   runVideos   clips a run starts at once in its first pass (lib/queue/orchestrator.ts);
 *               each vendor still holds its own limit (flowSlots, one window for ChatGPT/Grok).
 *   workerJobs  jobs the worker runs at once — remakes from the auto-fix, the QC agent and the
 *               editor (scripts/worker.ts); two jobs of one shot never run together.
 *   workerRuns  videos the worker carries through their steps at once (frames, clips), beside
 *               the remakes (scripts/worker.ts). Before 2026-12-18 one video and only while no remake ran.
 *   apiImages   images at once on ONE API service (OpenAI API, fal), all its keys together, for the
 *               whole process (lib/providers/apiSlots.ts): runs, remakes and QC redraws share it.
 *   apiClips    clips at once on ONE API service (Grok, Gemini, Google Flow API, fal), all its keys
 *               together (lib/providers/apiSlots.ts). API keys are not paced otherwise.
 *
 * No real cap (MAX_AT_ONCE): the owner types any number; `safe` is where the page warns.
 *
 * The value set on the page wins; else the environment (FLOW_SLOTS, VIDEO_CONCURRENCY,
 * WORKER_JOBS in .env.local); else the default.
 */

export type AtOnceKey = 'flowSlots' | 'runVideos' | 'workerJobs' | 'workerRuns' | 'apiClips' | 'apiImages';

/** Any number up to this: a guard against a typo, not a limit. */
export const MAX_AT_ONCE = 999;

export const AT_ONCE: Record<AtOnceKey, { env: string; fallback: number; min: number; max: number; safe: number; label: string; about: string }> = {
  flowSlots: {
    env: 'FLOW_SLOTS',
    // 2 by default (the owner's call, 2026-11-18): raise it on the page once an account has run clean.
    fallback: 2,
    min: 1,
    max: MAX_AT_ONCE,
    safe: 5,
    label: 'Clips at once per Flow account',
    about: 'How many clips one Google Flow account makes at the same time. More finishes sooner; Google may flag a busy account.',
  },
  runVideos: {
    env: 'VIDEO_CONCURRENCY',
    fallback: 6,
    min: 1,
    max: MAX_AT_ONCE,
    safe: 12,
    label: 'Clips a run starts at once',
    about: 'When a video is first made, how many of its clips are sent at the same time (each account still keeps its own limit).',
  },
  workerJobs: {
    env: 'WORKER_JOBS',
    fallback: 4,
    min: 1,
    max: MAX_AT_ONCE,
    safe: 8,
    label: 'Remakes at once',
    about: 'How many remakes (auto-fix, QC agent, Regenerate) the worker runs at the same time. Two remakes of one shot never run together.',
  },
  workerRuns: {
    env: 'WORKER_RUNS',
    fallback: 2,
    min: 1,
    max: MAX_AT_ONCE,
    safe: 4,
    label: 'Videos at once',
    about: 'How many videos the worker carries through their steps at the same time (drawing the frames, making the clips), beside the remakes. Each account still keeps its own limit.',
  },
  apiClips: {
    env: 'API_CLIPS',
    fallback: 8,
    min: 1,
    max: MAX_AT_ONCE,
    safe: 20,
    label: 'Clips at once per API service',
    about: 'How many clips one API service (Grok, Gemini, Google Flow API, fal) makes at the same time, all its keys together. A rate-limited call waits and is sent again.',
  },
  apiImages: {
    env: 'API_IMAGES',
    fallback: 8,
    min: 1,
    max: MAX_AT_ONCE,
    safe: 16,
    label: 'Images at once per API service',
    about: 'How many images one API service (OpenAI API, fal) draws at the same time, all its keys together, for every video and remake. A rate-limited call waits and is sent again; too many at once can time out.',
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
