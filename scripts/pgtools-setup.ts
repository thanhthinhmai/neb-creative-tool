/**
 * Installs pg_dump, pg_restore and psql (PostgreSQL 16, the EnterpriseDB
 * Windows build) for the database backup without Docker — lib/backup/db.ts
 * uses them when PG_BIN points at the folder. The desktop app ships this
 * folder; on a computer that runs Postgres in Docker nothing needs it.
 * Only the three tools and the DLLs they load are kept (~30 MB of the 320 MB zip).
 * Run: npm run pgtools:setup   (into PG_BIN, else %LOCALAPPDATA%/creative-tool/pgtools)
 */
import { execFile } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const VERSION = '16.14-1';
const ZIP = `https://get.enterprisedb.com/postgresql/postgresql-${VERSION}-windows-x64-binaries.zip`;
const TOOLS = ['pg_dump.exe', 'pg_restore.exe', 'psql.exe'];

async function main() {
  if (process.platform !== 'win32') throw new Error('This installer fetches the Windows build (macOS: the desktop build bundles its own).');
  const dir =
    process.env.PG_BIN?.trim() || path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'creative-tool', 'pgtools');
  const work = path.join(dir, '.download');
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const zip = path.join(work, 'pg.zip');
  console.log(`downloading ${ZIP}`);
  const res = await fetch(ZIP);
  if (!res.ok || !res.body) throw new Error(`download failed: ${res.status}`);
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(zip));
  // Windows' own bsdtar reads zip; by path, because Git's tar reads "C:" as a host.
  const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  await promisify(execFile)(tar, ['-xf', zip, '-C', work, 'pgsql/bin'], { maxBuffer: 1 << 24 });
  const bin = path.join(work, 'pgsql', 'bin');
  for (const name of await readdir(bin)) {
    if (TOOLS.includes(name) || name.toLowerCase().endsWith('.dll')) await rename(path.join(bin, name), path.join(dir, name));
  }
  await rm(work, { recursive: true, force: true });
  for (const t of TOOLS) if (!existsSync(path.join(dir, t))) throw new Error(`installed, but ${t} is missing in ${dir}`);
  const { stdout } = await promisify(execFile)(path.join(dir, 'pg_dump.exe'), ['--version']);
  console.log(`installed: ${stdout.trim()} in ${dir}\nset PG_BIN=${dir} to back up without Docker`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
