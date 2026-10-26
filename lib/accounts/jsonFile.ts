import { copyFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { snapshotDaily } from './backup';
import { isSealed, seal, SECRET_FILE, unseal } from './vault';

/**
 * The small JSON files the account stores live in (proxies, API keys, account
 * health), read and written by the app and the worker at once.
 *
 * A file that is not there reads as empty. Any other failure to read it — on
 * Windows a file being swapped in by another process can refuse to open for
 * a moment — is tried again, then the last good copy is used; it never reads
 * as empty, because the next save would then write the empty list over the
 * real one (that is how the proxy list was once lost). Each save keeps the
 * previous file as `.bak`.
 */

const good = new Map<string, { mtime: number; data: unknown }>();

function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function readJson<T>(file: string, empty: () => T): T {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const mtime = statSync(file).mtimeMs;
      const hit = good.get(file);
      if (hit?.mtime === mtime) return structuredClone(hit.data) as T;
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      // Secret stores are sealed (lib/accounts/vault.ts); an older plain copy still reads, and is sealed on its next save.
      const data = isSealed(raw) ? unseal(raw) : raw;
      good.set(file, { mtime, data });
      return structuredClone(data) as T;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        // Gone for a moment while another process renames the new copy in: look again before calling it empty.
        if (attempt < 2) {
          sleepSync(20);
          continue;
        }
        return empty();
      }
      lastErr = err;
      sleepSync(30 * (attempt + 1));
    }
  }
  const hit = good.get(file);
  if (hit) return structuredClone(hit.data) as T;
  throw new Error(`Could not read ${path.basename(file)} (${lastErr instanceof Error ? lastErr.message : String(lastErr)}); not overwriting it.`);
}

export function writeJson(file: string, data: unknown, mode?: number): void {
  // The day's first save: copy the stores as they were (backups/accounts-<date>).
  snapshotDaily();
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    copyFileSync(file, `${file}.bak`);
  } catch {
    /* first save */
  }
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const body = SECRET_FILE.test(path.basename(file)) ? seal(data) : data;
  writeFileSync(tmp, JSON.stringify(body, null, 2), mode ? { mode } : undefined);
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, file);
      break;
    } catch (err) {
      // Windows: the target is open in another process for a moment.
      if (attempt >= 5) throw err;
      sleepSync(40 * (attempt + 1));
    }
  }
  good.delete(file);
}
