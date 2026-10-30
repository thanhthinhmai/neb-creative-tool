import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';

/**
 * The desktop app's own Postgres: a real Postgres 16 (the same as the Docker
 * one on the web/VPS install, so the schema, the queries and pg_dump files are
 * the same), run from the binaries in the embedded-postgres package, with its
 * data in <dir>/cluster. No Docker, nothing installed system-wide.
 *
 * Listens on 127.0.0.1 only, on the first free port from 54330. The password
 * is random, made once and kept in <dir>/password (only the app reads it).
 * The database is "creative", owned by the user "creative" — the names the
 * Docker setup uses, so a dump from one restores into the other.
 *
 * Started with `pg_ctl start`, not the package's start(): Postgres refuses to
 * run with administrator rights, and on Windows pg_ctl drops them first (an app
 * opened with "Run as administrator", a computer without UAC, the build
 * machines). Its own log goes to <dir>/postgres.log.
 *
 * Stopped with `pg_ctl stop -m fast`: a clean shutdown, so there is no crash
 * recovery on the next start. The package's own stop() is `taskkill /f` on
 * Windows. A Postgres left running by an app that died is stopped the same way.
 */

const USER = 'creative';
const DATABASE = 'creative';
const FIRST_PORT = 54330;

function freePort(from: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const tryPort = (p: number) => {
      if (p > from + 50) return reject(new Error(`No free port from ${from}.`));
      const srv = net.createServer();
      srv.once('error', () => tryPort(p + 1));
      srv.once('listening', () => srv.close(() => resolve(p)));
      srv.listen(p, '127.0.0.1');
    };
    tryPort(from);
  });
}

function password(dir: string): string {
  const file = path.join(dir, 'password');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const pw = randomBytes(24).toString('base64url');
  writeFileSync(file, pw, { mode: 0o600 });
  return pw;
}

/** pg_ctl from the binary package that embedded-postgres runs postgres from. */
async function pgCtl(): Promise<string> {
  const plat = os.platform() === 'win32' ? 'windows' : os.platform();
  const mod = (await import(`@embedded-postgres/${plat}-${os.arch()}`)) as {
    pg_ctl: string;
  };
  return mod.pg_ctl;
}

async function ctlStop(cluster: string, log: (line: string) => void): Promise<boolean> {
  try {
    await promisify(execFile)(await pgCtl(), ['stop', '-D', cluster, '-m', 'fast', '-w', '-t', '60'], { windowsHide: true });
    return true;
  } catch (e) {
    log(`pg_ctl stop: ${e instanceof Error ? e.message.trim() : e}`);
    return false;
  }
}

/** The last lines of a log file, for an error message. */
function tail(file: string, lines = 6): string {
  if (!existsSync(file)) return '';
  return readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(-lines).join(' | ');
}

async function ctlStart(cluster: string, port: number, logFile: string): Promise<void> {
  const ctl = await pgCtl();
  const args = ['start', '-D', cluster, '-w', '-t', '120', '-l', logFile, '-o', `-p ${port} -c listen_addresses=127.0.0.1`];
  // stdio ignored: the server pg_ctl leaves running would otherwise hold our pipes open.
  const code = await new Promise<number | null>((resolve, reject) => {
    const p = spawn(ctl, args, { stdio: 'ignore', windowsHide: true });
    p.once('error', reject);
    p.once('exit', resolve);
  });
  if (code !== 0) {
    const last = tail(logFile);
    throw new Error(`The database did not start (pg_ctl exit ${code})${last ? `: ${last}` : ''}`);
  }
}

/** The pid in postmaster.pid when that process is alive: a Postgres an earlier run never stopped. */
function leftoverPid(cluster: string): number | null {
  const file = path.join(cluster, 'postmaster.pid');
  if (!existsSync(file)) return null;
  const pid = Number(readFileSync(file, 'utf8').split(/\r?\n/)[0]);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

export interface EmbeddedDb {
  url: string;
  port: number;
  stop: () => Promise<void>;
}

export async function startEmbeddedDb(opts: { dir: string; port?: number; log?: (line: string) => void }): Promise<EmbeddedDb> {
  const log = opts.log ?? (() => {});
  mkdirSync(opts.dir, { recursive: true });
  const cluster = path.join(opts.dir, 'cluster');
  const fresh = !existsSync(path.join(cluster, 'PG_VERSION'));
  const pw = password(opts.dir);
  const left = fresh ? null : leftoverPid(cluster);
  if (left) {
    log(`stopping a Postgres left running (pid ${left})`);
    await ctlStop(cluster, log);
  }
  const port = opts.port ?? (await freePort(FIRST_PORT));
  if (fresh) {
    log('creating the database cluster');
    // Loaded only here: on load the package hooks process exit with a handler that throws.
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    await new EmbeddedPostgres({
      databaseDir: cluster,
      user: USER,
      password: pw,
      port,
      persistent: true,
      authMethod: 'scram-sha-256',
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
      postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
      onLog: (m) => log(String(m).trim()),
      onError: (m) => log(`error: ${m instanceof Error ? m.message : String(m).trim()}`),
    }).initialise();
  }
  log(`starting on 127.0.0.1:${port}`);
  await ctlStart(cluster, port, path.join(opts.dir, 'postgres.log'));
  const client = new pg.Client({
    host: '127.0.0.1',
    port,
    user: USER,
    password: pw,
    database: 'postgres',
  });
  await client.connect();
  try {
    const has = await client.query('select 1 from pg_database where datname = $1', [DATABASE]);
    if (!has.rowCount) await client.query(`create database ${DATABASE}`);
  } finally {
    await client.end();
  }
  return {
    url: `postgres://${USER}:${encodeURIComponent(pw)}@127.0.0.1:${port}/${DATABASE}`,
    port,
    stop: async () => {
      if (await ctlStop(cluster, log)) return;
      const pid = leftoverPid(cluster);
      if (pid) process.kill(pid);
    },
  };
}
