import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { download, makeExecutable, toolPlatform, unzip } from './install';

/**
 * pg_dump, pg_restore and psql 16 (the EnterpriseDB build) for the database
 * backup without Docker. lib/backup/db.ts uses them when PG_BIN points at the
 * folder holding them. The desktop app ships them; a computer that runs
 * Postgres in Docker needs none of this.
 *
 * Only the three tools and the libraries they load are kept.
 *   Windows  <dir>/pg_dump.exe … + DLLs        PG_BIN=<dir>         ~60 MB of the 325 MB zip
 *   macOS    <dir>/bin/pg_dump … + <dir>/lib    PG_BIN=<dir>/bin     (the tools load ../lib)
 */

const VERSION = '16.14-1';
const ZIP: Record<string, string> = {
  win: `https://get.enterprisedb.com/postgresql/postgresql-${VERSION}-windows-x64-binaries.zip`,
  mac: `https://get.enterprisedb.com/postgresql/postgresql-${VERSION}-osx-binaries.zip`,
};
const TOOLS = ['pg_dump', 'pg_restore', 'psql'];
const exe = (name: string) => (process.platform === 'win32' ? `${name}.exe` : name);

/** The folder with pg_dump in an install made by installPgTools (dir or dir/bin), or null. */
export function pgToolsBin(dir: string): string | null {
  for (const d of [dir, path.join(dir, 'bin')]) if (existsSync(path.join(d, exe('pg_dump')))) return d;
  return null;
}

export async function installPgTools(dir: string, log: (line: string) => void = console.log): Promise<string> {
  const plat = toolPlatform();
  const url = ZIP[plat];
  if (!url) throw new Error('pg_dump is fetched for Windows and macOS only; on Linux install postgresql-client-16.');
  const work = path.join(dir, '.download');
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  try {
    const zip = path.join(work, 'pg.zip');
    await download(url, zip, log);
    log('unpacking');
    if (plat === 'win') {
      await unzip(zip, work, ['pgsql/bin']);
      const bin = path.join(work, 'pgsql', 'bin');
      for (const name of await readdir(bin)) {
        if (TOOLS.map(exe).includes(name) || name.toLowerCase().endsWith('.dll')) await rename(path.join(bin, name), path.join(dir, name));
      }
    } else {
      await unzip(zip, work, [...TOOLS.map((t) => `pgsql/bin/${t}`), 'pgsql/lib/*.dylib']);
      for (const sub of ['bin', 'lib']) {
        await rm(path.join(dir, sub), { recursive: true, force: true });
        await rename(path.join(work, 'pgsql', sub), path.join(dir, sub));
      }
      for (const t of TOOLS) await makeExecutable(path.join(dir, 'bin', t));
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  const bin = pgToolsBin(dir);
  if (!bin) throw new Error(`installed, but pg_dump is missing in ${dir}`);
  for (const t of TOOLS) if (!existsSync(path.join(bin, exe(t)))) throw new Error(`installed, but ${t} is missing in ${bin}`);
  const { stdout } = await promisify(execFile)(path.join(bin, exe('pg_dump')), ['--version'], { windowsHide: true });
  log(`installed: ${stdout.trim()} in ${bin}`);
  return bin;
}
