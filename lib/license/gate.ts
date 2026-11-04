/**
 * The app's own check of the desktop license (proxy.ts), behind the one in
 * desktop/main.ts. Only when the desktop app starts Next with CT_LICENSE_GATE
 * (a licensed build): it writes the lease there after each renewal
 * (desktop/main.ts writeGate). No file, a bad signature, another computer or a
 * lease run out → every page and API answers "locked".
 */
import { readFileSync, statSync } from 'node:fs';
import { leaseProblem, readLease } from './lease';

interface Gate {
  deviceId: string;
  lease?: string | null;
  clock?: number;
  refused?: string | null;
  /** An install from before licensing, before it has a key: works until then. */
  graceUntil?: number | null;
}

let cache: { mtime: number; gate: Gate | null } | null = null;

function readGate(file: string): Gate | null {
  try {
    const mtime = statSync(file).mtimeMs;
    if (cache?.mtime === mtime) return cache.gate;
    const gate = JSON.parse(readFileSync(file, 'utf8')) as Gate;
    cache = { mtime, gate };
    return gate;
  } catch {
    return null;
  }
}

/** Why the app is locked now, or null (also when this is not a licensed desktop install). */
export function licenseLock(): string | null {
  const file = process.env.CT_LICENSE_GATE?.trim();
  if (!file) return null;
  const g = readGate(file);
  if (!g?.deviceId) return 'No license on this computer.';
  if (g.refused) return g.refused;
  const now = Date.now();
  if (!g.lease && g.graceUntil && now < g.graceUntil) return null;
  return leaseProblem(readLease(g.lease), g.deviceId, now, g.clock ?? 0);
}
