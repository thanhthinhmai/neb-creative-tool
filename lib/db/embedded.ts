import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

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
  const port = opts.port ?? (await freePort(FIRST_PORT));
  const pg = new EmbeddedPostgres({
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
  });
  if (fresh) {
    log('creating the database cluster');
    await pg.initialise();
  }
  await pg.start();
  const client = pg.getPgClient('postgres', '127.0.0.1');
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
    stop: () => pg.stop(),
  };
}
