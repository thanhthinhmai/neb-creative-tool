import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { profilesRoot } from '../paths';

/**
 * YouTube refuses a computer that asks too often (429, "confirm you're not a bot"), every video of
 * it, for hours. So what the app reads by itself goes one at a time, and stops for a while once
 * refused. A clone a person starts is always tried; one that works ends the rest.
 * Kept in a file: the server and the worker are two processes.
 */

const REST_MS = 3 * 3_600_000;
/** Between two reads. */
const GAP_MS = 1_000;

const file = () => path.join(profilesRoot(), 'youtube-rest.json');

export const isYouTube = (url: string) => /^https?:\/\/([\w-]+\.)*(youtube\.com|youtu\.be)\//i.test(url);

/** Whether yt-dlp's words say that the site refuses this computer (not that one video is closed). */
export const refusesUs = (stderr: string) => /ip address is blocked|rate-limit(?!.*login)|too many requests|http error 429|not a bot/i.test(stderr);

/** Until when YouTube is left alone; null = it may be asked. */
export function youTubeRest(): Date | null {
  try {
    const until = Number((JSON.parse(readFileSync(file(), 'utf8')) as { until?: number }).until);
    return until > Date.now() ? new Date(until) : null;
  } catch {
    return null;
  }
}

export function restYouTube(): void {
  const until = Date.now() + REST_MS;
  console.warn(`[youtube] refuses this computer: left alone until ${new Date(until).toLocaleTimeString()}`);
  mkdirSync(path.dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify({ until }));
}

export function youTubeAnswered(): void {
  rmSync(file(), { force: true });
}

export const restMessage = (until: Date) =>
  `YouTube refuses this computer for now (too many requests). The app asks it again after ${until.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`;

const g = globalThis as unknown as { __youTubeTurn?: Promise<unknown> };

/** Run a read of the app's own when the one before it is done. Throws without asking while YouTube is left alone. */
export function youTubeTurn<T>(run: () => Promise<T>): Promise<T> {
  const p = (g.__youTubeTurn ?? Promise.resolve()).then(() => {
    const until = youTubeRest();
    if (until) throw new Error(restMessage(until));
    return run();
  });
  g.__youTubeTurn = p.then(
    () => new Promise((r) => setTimeout(r, GAP_MS)),
    () => (youTubeRest() ? undefined : new Promise((r) => setTimeout(r, GAP_MS))),
  );
  return p;
}
