import { readFileSync } from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { resourcesDir } from '../paths';

/**
 * Bring a database up to the schema, from the numbered files in drizzle/
 * (made with `npx drizzle-kit generate --name <what>` after changing
 * lib/db/schema.ts). Run before the app and the worker start: by
 * `npm run db:migrate` on the web/VPS install, by the desktop app itself on
 * every start and after every update.
 *
 * A database made before migrations existed (by `drizzle-kit push` and ALTERs
 * typed by hand) has every table but no record of migrations. It is adopted:
 * the first file (0000_baseline, the schema as it was then) is recorded as
 * applied without running, and only the later ones run.
 *
 * A database that already has tables is dumped first (lib/backup/db.ts, kind
 * before-migrate) whenever something is about to change; if the dump fails,
 * nothing is changed unless the caller says so.
 */

export interface MigrateResult {
  /** An existing database recorded at the baseline. */
  adopted: boolean;
  /** Files applied this time, oldest first. */
  applied: string[];
  /** The dump made first, if any. */
  backup: string | null;
}

export const migrationsFolder = () => process.env.MIGRATIONS_DIR?.trim() || path.join(resourcesDir(), 'drizzle');

function tags(folder: string): { tag: string; when: number }[] {
  const journal = JSON.parse(readFileSync(path.join(folder, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string; when: number }[] };
  return journal.entries.map((e) => ({ tag: e.tag, when: e.when }));
}

export async function migrateDb(opts: {
  url?: string;
  /** Dump the database before changing it; returns the dump's name. */
  backup?: () => Promise<string>;
  /** Go on when the dump fails (a fresh install, no pg_dump yet). */
  withoutBackup?: boolean;
  log?: (line: string) => void;
} = {}): Promise<MigrateResult> {
  const log = opts.log ?? (() => {});
  const url = opts.url ?? process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set.');
  const folder = migrationsFolder();
  const files = readMigrationFiles({ migrationsFolder: folder });
  const names = tags(folder);
  const pool = new Pool({ connectionString: url.replace('@localhost:', '@127.0.0.1:'), max: 2 });
  try {
    await pool.query('create schema if not exists drizzle');
    await pool.query('create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)');
    const recorded = Number((await pool.query('select count(*)::int as n from drizzle.__drizzle_migrations')).rows[0].n);
    const hasTables = (await pool.query(`select to_regclass('public.runs') is not null as yes`)).rows[0].yes as boolean;

    let adopted = false;
    if (recorded === 0 && hasTables) {
      await pool.query('insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)', [files[0].hash, files[0].folderMillis]);
      adopted = true;
      log(`existing database recorded at ${names[0].tag}`);
    }

    const last = (await pool.query('select max(created_at) as at from drizzle.__drizzle_migrations')).rows[0].at;
    const lastAt = last == null ? -1 : Number(last);
    const pending = names.filter((n) => n.when > lastAt).map((n) => n.tag);
    if (!pending.length) return { adopted, applied: [], backup: null };

    let backup: string | null = null;
    if (hasTables && opts.backup) {
      try {
        backup = await opts.backup();
        log(`dumped first: ${backup}`);
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        if (!opts.withoutBackup) throw new Error(`Not migrated: the dump before it failed (${why}).`);
        log(`dump failed, going on: ${why}`);
      }
    }
    log(`applying ${pending.join(', ')}`);
    await migrate(drizzle(pool), { migrationsFolder: folder });
    return { adopted, applied: pending, backup };
  } finally {
    await pool.end();
  }
}
