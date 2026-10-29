/**
 * Installs pg_dump, pg_restore and psql 16 (lib/tools/pgtools.ts) for the
 * database backup without Docker.
 * Run: npm run pgtools:setup [-- --dir <folder>]
 *   into --dir, else PG_BIN, else %LOCALAPPDATA%/creative-tool/pgtools (~/.creative-tool/pgtools)
 */
import os from 'node:os';
import path from 'node:path';
import { installPgTools } from '../lib/tools/pgtools';

function target(): string {
  const i = process.argv.indexOf('--dir');
  if (i > 0 && process.argv[i + 1]) return path.resolve(process.argv[i + 1]);
  if (process.env.PG_BIN?.trim()) return process.env.PG_BIN.trim();
  return process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'creative-tool', 'pgtools')
    : path.join(os.homedir(), '.creative-tool', 'pgtools');
}

installPgTools(target())
  .then((bin) => console.log(`set PG_BIN=${bin} to back up without Docker`))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
