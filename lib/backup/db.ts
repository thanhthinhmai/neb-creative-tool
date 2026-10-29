import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { profileDir } from '../browser/chrome';
import { readJson, writeJson } from '../accounts/jsonFile';

/**
 * Backups of the database (videos, projects, static ads, users, API tokens,
 * webhooks — everything in Postgres) with pg_dump, in its compressed custom
 * format (.dump), restorable with pg_restore.
 *
 * Where pg_dump comes from, first that works:
 *   PG_DUMP_DOCKER=<container>   pg_dump inside that Docker container
 *   PG_BIN=<folder>              pg_dump / pg_restore from that folder
 *   pg_dump on the PATH          (a VPS with postgresql-client)
 *   a running Docker container that publishes DATABASE_URL's port
 *                                (this computer: creative_db)
 *
 * Files: BACKUP_DIR or <stores>/backups/db, named
 * creative-<date>-<time>-<kind>.dump (kind: auto | manual | before-restore |
 * before-migrate (lib/db/migrate.ts) | upload).
 * Daily automatic dump at the chosen hour (started by instrumentation.ts in
 * the app server), the last `keep` days kept; optionally copied to a second
 * folder (another disk, a mounted share). A restore always dumps first.
 * One operation at a time.
 */

export type DumpKind = 'auto' | 'manual' | 'before-restore' | 'before-migrate' | 'upload';

export interface DbBackupSettings {
  enabled: boolean;
  /** Hour of the day (0–23, this computer's time) for the automatic dump. */
  hour: number;
  /** Days of automatic and manual dumps kept. */
  keep: number;
  /** A second folder every dump is copied to; '' = none. */
  copyDir: string;
}

export interface DbBackupState {
  last: { at: number; ok: boolean; name: string | null; bytes: number; ms: number; error: string | null; kind: DumpKind } | null;
  /** Day (YYYY-MM-DD) of the last automatic dump that worked. */
  lastAutoDay: string | null;
  running: { kind: DumpKind | 'restore'; since: number } | null;
}

export interface DumpFile {
  name: string;
  kind: DumpKind;
  at: number;
  bytes: number;
}

const DEFAULTS: DbBackupSettings = { enabled: true, hour: 3, keep: 14, copyDir: '' };
const SAFETY_DAYS = 30;
const NAME = /^creative-\d{4}-\d{2}-\d{2}-\d{6}-(auto|manual|before-restore|before-migrate|upload)\.dump$/;

const stores = () => path.dirname(profileDir('flow'));
const settingsFile = () => path.join(stores(), 'db-backup-settings.json');
const stateFile = () => path.join(stores(), 'db-backup-state.json');
export const dumpDir = () => process.env.BACKUP_DIR?.trim() || path.join(stores(), 'backups', 'db');

// ── Settings and state ───────────────────────────────────────────────────

export function readDbBackupSettings(): DbBackupSettings {
  return { ...DEFAULTS, ...readJson<Partial<DbBackupSettings>>(settingsFile(), () => ({})) };
}

export function saveDbBackupSettings(input: Partial<DbBackupSettings>): DbBackupSettings {
  const cur = readDbBackupSettings();
  const next = { ...cur };
  if (input.enabled !== undefined) next.enabled = Boolean(input.enabled);
  if (input.hour !== undefined) {
    const h = Number(input.hour);
    if (!Number.isInteger(h) || h < 0 || h > 23) throw new Error('Hour: 0 to 23.');
    next.hour = h;
  }
  if (input.keep !== undefined) {
    const k = Number(input.keep);
    if (!Number.isInteger(k) || k < 1 || k > 365) throw new Error('Keep: 1 to 365 days.');
    next.keep = k;
  }
  if (input.copyDir !== undefined) {
    const d = String(input.copyDir).trim();
    if (d && !path.isAbsolute(d)) throw new Error('The second folder must be a full path, e.g. D:\\Backups\\creative or /mnt/backup/creative.');
    if (d && !existsSync(d)) throw new Error(`The folder ${d} does not exist.`);
    next.copyDir = d;
  }
  writeJson(settingsFile(), next);
  return next;
}

function readState(): DbBackupState {
  return { last: null, lastAutoDay: null, running: null, ...readJson<Partial<DbBackupState>>(stateFile(), () => ({})) };
}

function writeState(change: (s: DbBackupState) => DbBackupState) {
  writeJson(stateFile(), change(readState()));
}

export function dbBackupState(): DbBackupState {
  const s = readState();
  // A run left "running" by a server that died is not running.
  if (s.running && Date.now() - s.running.since > 2 * 3_600_000) s.running = null;
  return s;
}

// ── How to reach pg_dump ─────────────────────────────────────────────────

interface Conn {
  user: string;
  password: string;
  host: string;
  port: string;
  database: string;
}

function conn(): Conn {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error('DATABASE_URL is not set.');
  const u = new URL(raw);
  return {
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    host: u.hostname,
    port: u.port || '5432',
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
}

export type Method = { kind: 'docker'; container: string } | { kind: 'local'; bin: string };

let methodCache: { at: number; method: Method | null; error: string | null } | null = null;

function works(cmd: string, args: string[]): boolean {
  try {
    return spawnSync(cmd, args, { timeout: 15_000, windowsHide: true }).status === 0;
  } catch {
    return false;
  }
}

/** How dumps are made here, or why they cannot be. Cached a minute. */
export function dumpMethod(): { method: Method | null; error: string | null } {
  if (methodCache && Date.now() - methodCache.at < 60_000) return methodCache;
  let method: Method | null = null;
  let error: string | null = null;
  const forced = process.env.PG_DUMP_DOCKER?.trim();
  const binDir = process.env.PG_BIN?.trim();
  if (forced) method = { kind: 'docker', container: forced };
  else if (binDir) method = { kind: 'local', bin: binDir };
  else if (works('pg_dump', ['--version'])) method = { kind: 'local', bin: '' };
  else {
    try {
      const port = conn().port;
      const r = spawnSync('docker', ['ps', '--filter', `publish=${port}`, '--format', '{{.Names}}'], { timeout: 15_000, windowsHide: true, encoding: 'utf8' });
      const name = r.status === 0 ? r.stdout.split(/\r?\n/).find(Boolean) : undefined;
      if (name) method = { kind: 'docker', container: name.trim() };
    } catch {
      /* no docker */
    }
    if (!method) error = 'pg_dump was not found: install the PostgreSQL client (postgresql-client), set PG_BIN, or PG_DUMP_DOCKER=<container>.';
  }
  methodCache = { at: Date.now(), method, error };
  return methodCache;
}

export function describeMethod(m: Method | null): string {
  if (!m) return 'not available';
  return m.kind === 'docker' ? `pg_dump in Docker container “${m.container}”` : `pg_dump on this computer${m.bin ? ` (${m.bin})` : ''}`;
}

/** The command for a Postgres tool, its arguments and environment (the password goes in PGPASSWORD, never on the command line). */
function command(tool: 'pg_dump' | 'pg_restore', args: string[]): { cmd: string; args: string[]; env: NodeJS.ProcessEnv } {
  const { method, error } = dumpMethod();
  if (!method) throw new Error(error ?? 'pg_dump is not available.');
  const c = conn();
  if (method.kind === 'docker') {
    // Inside the container the server is local: its own socket, the same user and database.
    return {
      cmd: 'docker',
      args: ['exec', '-i', '-e', 'PGPASSWORD', method.container, tool, '-U', c.user, '-d', c.database, ...args],
      env: { ...process.env, PGPASSWORD: c.password },
    };
  }
  const bin = method.bin ? path.join(method.bin, tool) : tool;
  const host = c.host === 'localhost' ? '127.0.0.1' : c.host;
  return { cmd: bin, args: ['-h', host, '-p', c.port, '-U', c.user, '-d', c.database, ...args], env: { ...process.env, PGPASSWORD: c.password } };
}

// ── Files ────────────────────────────────────────────────────────────────

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const dayOf = (t = new Date()) => `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
const stamp = (t = new Date()) => `${dayOf(t)}-${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}`;

export function isDumpName(name: string): boolean {
  return NAME.test(name);
}

export function dumpPath(name: string): string {
  if (!isDumpName(name)) throw new Error('No such dump.');
  const p = path.join(dumpDir(), name);
  if (!existsSync(p)) throw new Error('No such dump.');
  return p;
}

export function listDumps(): DumpFile[] {
  try {
    return readdirSync(dumpDir())
      .filter(isDumpName)
      .map((name) => {
        const st = statSync(path.join(dumpDir(), name));
        return { name, kind: NAME.exec(name)![1] as DumpKind, at: st.mtimeMs, bytes: st.size };
      })
      .sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

/** A real pg_dump custom-format file starts with "PGDMP". */
function looksLikeDump(file: string): boolean {
  try {
    const fd = openSync(file, 'r');
    const b = Buffer.alloc(5);
    readSync(fd, b, 0, 5, 0);
    closeSync(fd);
    return b.toString('latin1') === 'PGDMP';
  } catch {
    return false;
  }
}

function prune(dir: string, keepDays: number) {
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter(isDumpName).sort();
  } catch {
    return;
  }
  const newestRegular = names.filter((n) => /-(auto|manual)\.dump$/.test(n)).pop();
  for (const n of names) {
    if (n === newestRegular) continue; // always keep at least the newest one
    const p = path.join(dir, n);
    const ageDays = (Date.now() - statSync(p).mtimeMs) / 86_400_000;
    const limit = /-(auto|manual)\.dump$/.test(n) ? keepDays : SAFETY_DAYS;
    if (ageDays > limit) rmSync(p, { force: true });
  }
}

// ── Running ──────────────────────────────────────────────────────────────

let busy = false;

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv, io: { out?: string; input?: string }, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, windowsHide: true, stdio: [io.input ? 'pipe' : 'ignore', io.out ? 'pipe' : 'ignore', 'pipe'] });
    let err = '';
    child.stderr!.on('data', (d) => (err = (err + d.toString()).slice(-4000)));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    // With an output file, done means the process ended AND the file is fully written.
    const written = io.out
      ? new Promise<void>((ok, fail) => {
          const ws = createWriteStream(io.out!);
          ws.on('finish', () => ok());
          ws.on('error', fail);
          child.stdout!.pipe(ws);
        })
      : Promise.resolve();
    if (io.input) createReadStream(io.input).pipe(child.stdin!);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) written.then(resolve, reject);
      // The password is never in stderr (it is passed in PGPASSWORD), but be sure.
      else reject(new Error((err.trim() || `exited with ${code}`).split(conn().password || '\u0000').join('•••').slice(0, 600)));
    });
  });
}

async function dumpNow(kind: DumpKind): Promise<DumpFile> {
  const dir = dumpDir();
  mkdirSync(dir, { recursive: true });
  const name = `creative-${stamp()}-${kind}.dump`;
  const final = path.join(dir, name);
  const tmp = `${final}.part`;
  const c = command('pg_dump', ['-Fc', '--no-owner', '--no-acl']);
  try {
    await run(c.cmd, c.args, c.env, { out: tmp }, 30 * 60_000);
    if (!looksLikeDump(tmp)) throw new Error('pg_dump finished but the file is not a dump.');
    renameSync(tmp, final);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  const st = statSync(final);
  return { name, kind, at: st.mtimeMs, bytes: st.size };
}

/** Copy to the second folder and prune both. Errors here do not fail the dump; they are returned. */
function afterDump(file: DumpFile): string | null {
  const s = readDbBackupSettings();
  prune(dumpDir(), s.keep);
  if (!s.copyDir) return null;
  try {
    copyFileSync(path.join(dumpDir(), file.name), path.join(s.copyDir, file.name));
    prune(s.copyDir, s.keep);
    return null;
  } catch (e) {
    return `Saved here, but the copy to ${s.copyDir} failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function notifyFailure(text: string) {
  try {
    const { notifyEvent } = await import('../notify');
    await notifyEvent({ at: Date.now(), account: 'backup:db', kind: 'backup-failed', text });
  } catch {
    /* never blocks */
  }
}

/** Make a dump now. Throws when another backup or restore is running. */
export async function backupDb(kind: 'auto' | 'manual' | 'before-migrate'): Promise<DumpFile & { warning: string | null }> {
  if (busy || dbBackupState().running) throw new Error('A backup or restore is already running.');
  busy = true;
  const t0 = Date.now();
  writeState((s) => ({ ...s, running: { kind, since: t0 } }));
  try {
    const file = await dumpNow(kind);
    const warning = afterDump(file);
    writeState((s) => ({
      ...s,
      running: null,
      last: { at: Date.now(), ok: true, name: file.name, bytes: file.bytes, ms: Date.now() - t0, error: warning, kind },
      lastAutoDay: kind === 'auto' ? dayOf() : s.lastAutoDay,
    }));
    if (warning) void notifyFailure(`Database backup: ${warning}`);
    return { ...file, warning };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    writeState((s) => ({ ...s, running: null, last: { at: Date.now(), ok: false, name: null, bytes: 0, ms: Date.now() - t0, error, kind } }));
    void notifyFailure(`Database backup failed: ${error}`);
    throw new Error(error);
  } finally {
    busy = false;
  }
}

/** Keep an uploaded .dump in the list (it is restored separately). */
export function keepUpload(bytes: Buffer): DumpFile {
  if (bytes.subarray(0, 5).toString('latin1') !== 'PGDMP') throw new Error('This is not a pg_dump file (custom format, .dump).');
  mkdirSync(dumpDir(), { recursive: true });
  const name = `creative-${stamp()}-upload.dump`;
  writeFileSync(path.join(dumpDir(), name), bytes);
  const st = statSync(path.join(dumpDir(), name));
  return { name, kind: 'upload', at: st.mtimeMs, bytes: st.size };
}

/**
 * Put a dump back into the database: the database as it is now is dumped
 * first (kind before-restore), then pg_restore --clean in one transaction —
 * on any error nothing changes. Sign-ins are restored too, so browsers may
 * have to sign in again.
 */
export async function restoreDb(name: string): Promise<{ safety: DumpFile }> {
  const file = dumpPath(name);
  if (!looksLikeDump(file)) throw new Error('This file is not a pg_dump file.');
  if (busy || dbBackupState().running) throw new Error('A backup or restore is already running.');
  busy = true;
  writeState((s) => ({ ...s, running: { kind: 'restore', since: Date.now() } }));
  try {
    const safety = await dumpNow('before-restore');
    const c = command('pg_restore', ['--clean', '--if-exists', '--no-owner', '--no-acl', '--single-transaction', '--exit-on-error']);
    await run(c.cmd, c.args, c.env, { input: file }, 60 * 60_000);
    return { safety };
  } finally {
    writeState((s) => ({ ...s, running: null }));
    busy = false;
  }
}

export function deleteDump(name: string): void {
  rmSync(dumpPath(name), { force: true });
}

// ── The daily dump ───────────────────────────────────────────────────────

let started = false;

/** Called once by instrumentation.ts in the app server: checks every 10 minutes whether today's dump is due. */
export function startDbBackupSchedule(): void {
  if (started) return;
  started = true;
  const tick = () => {
    try {
      const s = readDbBackupSettings();
      if (!s.enabled) return;
      const now = new Date();
      if (now.getHours() < s.hour) return;
      const st = dbBackupState();
      if (st.lastAutoDay === dayOf(now) || st.running || busy) return;
      // A failed try waits an hour before the next one.
      if (st.last && !st.last.ok && st.last.kind === 'auto' && Date.now() - st.last.at < 3_600_000) return;
      void backupDb('auto').catch(() => {});
    } catch {
      /* the schedule never throws */
    }
  };
  setTimeout(tick, 60_000);
  setInterval(tick, 10 * 60_000).unref?.();
}
