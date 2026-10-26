import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { db } from '../db';

/**
 * Freeing disk when videos are deleted. A run's files (clips, frames, voice,
 * exports, the reference video…) live in public/generated under names the
 * rows mention. They are shared: a template keeps the reference video and its
 * preview, two runs can reuse one cached voice line. So a file goes only when
 * ALL hold:
 *   - no row of any table still mentions it (every column, JSON included);
 *   - it is not a cache entry (a .json sidecar of the same name: the app
 *     finds those by name, not through the database);
 *   - it sits in public/generated.
 * It is moved to .trash/library-<date>/ rather than deleted, and trash
 * folders older than TRASH_DAYS are emptied for good — so a mistake can be
 * undone for a week, and the disk is freed after that.
 */

const DIR = path.join(process.cwd(), 'public', 'generated');
const TRASH = path.join(process.cwd(), '.trash');
export const TRASH_DAYS = 7;
const NAME = /generated\/([A-Za-z0-9_-]+\.[A-Za-z0-9]+)/g;

type Rows = { rows?: { j: string }[] } & { j: string }[];

/** Every generated file a run's rows mention (run, shots, characters, jobs, project, social project). */
export async function filesOfRun(runId: string): Promise<string[]> {
  const names = new Set<string>();
  const queries = [
    sql`select row_to_json(t)::text as j from runs t where t.id = ${runId}`,
    sql`select row_to_json(t)::text as j from segments t where t.run_id = ${runId}`,
    sql`select row_to_json(t)::text as j from characters t where t.run_id = ${runId}`,
    sql`select row_to_json(t)::text as j from projects t where t.run_id = ${runId}`,
    sql`select row_to_json(t)::text as j from social_projects t where t.run_id = ${runId}`,
    sql`select row_to_json(t)::text as j from jobs t where t.run_id = ${runId}`,
  ];
  for (const q of queries) {
    try {
      const res = (await db.execute(q)) as unknown as Rows;
      for (const { j } of res.rows ?? res) for (const m of j.matchAll(NAME)) names.add(m[1]);
    } catch {
      /* a table without that column: nothing from it */
    }
  }
  return [...names];
}

/** Of these names, the ones some row of any table still mentions. */
export async function stillUsed(names: string[]): Promise<Set<string>> {
  const used = new Set<string>();
  if (!names.length) return used;
  const tables = (await db.execute(
    sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  )) as unknown as {
    rows?: { table_name: string }[];
  } & { table_name: string }[];
  // An explicit array: a JS array would go in as a tuple ($1, $2…), which ANY does not take.
  const likeList = sql.join(
    names.map((n) => sql`${`%${n}%`}`),
    sql`, `,
  );
  for (const { table_name } of tables.rows ?? tables) {
    if (!/^[a-z0-9_]+$/.test(table_name)) continue;
    const res = (await db.execute(
      sql`select row_to_json(t)::text as j from ${sql.raw(`"${table_name}"`)} t where row_to_json(t)::text like any(array[${likeList}])`,
    )) as unknown as Rows;
    for (const { j } of res.rows ?? res) for (const n of names) if (j.includes(n)) used.add(n);
    if (used.size === names.length) break;
  }
  return used;
}

export interface FreePlan {
  /** Files that go to the trash. */
  going: { name: string; bytes: number }[];
  /** Kept, and why. */
  kept: { name: string; why: 'used elsewhere' | 'cache entry' | 'missing' }[];
}

/**
 * Decide (dryRun) or do: move the given files to the trash when nothing else
 * uses them. Call AFTER the rows that used them were deleted.
 */
export async function freeFiles(names: string[], opts: { dryRun?: boolean; dir?: string } = {}): Promise<FreePlan & { bytes: number }> {
  const dir = opts.dir ?? DIR;
  const used = await stillUsed(names);
  const plan: FreePlan = { going: [], kept: [] };
  let all: Set<string>;
  try {
    all = new Set(await readdir(dir));
  } catch {
    all = new Set();
  }
  for (const name of names) {
    if (used.has(name)) plan.kept.push({ name, why: 'used elsewhere' });
    else if (all.has(name.replace(/\.[^.]+$/, '.json')) && !name.endsWith('.json')) plan.kept.push({ name, why: 'cache entry' });
    else if (!all.has(name)) plan.kept.push({ name, why: 'missing' });
    else plan.going.push({ name, bytes: (await stat(path.join(dir, name))).size });
  }
  const bytes = plan.going.reduce((n, f) => n + f.bytes, 0);
  if (!opts.dryRun && plan.going.length) {
    const trash = path.join(TRASH, `library-${new Date().toISOString().slice(0, 10)}`);
    await mkdir(trash, { recursive: true });
    for (const f of plan.going) await rename(path.join(dir, f.name), path.join(trash, f.name)).catch(() => {});
    void emptyOldTrash();
  }
  return { ...plan, bytes };
}

/** Empty library trash folders older than TRASH_DAYS. Never throws. */
export async function emptyOldTrash(): Promise<number> {
  let freed = 0;
  try {
    if (!existsSync(TRASH)) return 0;
    for (const name of await readdir(TRASH)) {
      if (!/^library-\d{4}-\d{2}-\d{2}$/.test(name)) continue;
      const day = Date.parse(name.slice('library-'.length));
      if (Number.isFinite(day) && Date.now() - day > TRASH_DAYS * 86_400_000) {
        await rm(path.join(TRASH, name), { recursive: true, force: true });
        freed++;
      }
    }
  } catch {
    /* tidying only */
  }
  return freed;
}
