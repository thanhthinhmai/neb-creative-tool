/**
 * The desktop app's first-run import from the web/VPS install (bundled to
 * desktop/dist/import.cjs, run by desktop/main.ts before the migrations).
 * What to import comes in the environment, each part optional:
 *   IMPORT_DUMP                 a pg_dump file (.dump) of the old database (Settings › Backup › Database)
 *   IMPORT_ACCOUNTS             an accounts + settings backup (.ctbackup, Account › Backup)
 *   IMPORT_ACCOUNTS_PASSWORD    its password
 *   IMPORT_GENERATED            the old public/generated folder (images, clips, renders)
 * Each part either finishes or leaves things as they were (the database restore
 * is one transaction). Exit 0 when all parts worked; 1 with the failures printed.
 * Chrome sign-ins are not carried over: they are tied to the old computer.
 */
import { existsSync, readFileSync } from 'node:fs';
import { cp, readdir } from 'node:fs/promises';
import { restoreBackup } from '../lib/accounts/backup';
import { keepUpload, restoreDb } from '../lib/backup/db';
import { pool } from '../lib/db';
import { generatedDir } from '../lib/paths';

const say = (line: string) => console.log(`import: ${line}`);

async function main() {
  const failed: string[] = [];
  const dump = process.env.IMPORT_DUMP?.trim();
  const accounts = process.env.IMPORT_ACCOUNTS?.trim();
  const generated = process.env.IMPORT_GENERATED?.trim();

  if (dump) {
    try {
      say(`database from ${dump}`);
      const kept = keepUpload(readFileSync(dump));
      await restoreDb(kept.name);
      say('database restored');
    } catch (e) {
      failed.push(`Database: ${e instanceof Error ? e.message : e}`);
    }
  }

  if (accounts) {
    try {
      say(`accounts and settings from ${accounts}`);
      const s = restoreBackup(readFileSync(accounts, 'utf8'), process.env.IMPORT_ACCOUNTS_PASSWORD ?? '');
      say(`restored ${s.apiKeys} API key(s), ${s.proxies} proxy(ies), ${s.settings} settings file(s)`);
    } catch (e) {
      failed.push(`Accounts backup: ${e instanceof Error ? e.message : e}`);
    }
  }

  if (generated) {
    try {
      if (!existsSync(generated)) throw new Error(`${generated} does not exist`);
      const n = (await readdir(generated)).length;
      say(`copying ${n} file(s) from ${generated}`);
      // A file already here under the same name is kept.
      await cp(generated, generatedDir(), { recursive: true, force: false, errorOnExist: false });
      say('files copied');
    } catch (e) {
      failed.push(`Files: ${e instanceof Error ? e.message : e}`);
    }
  }

  await pool.end().catch(() => {});
  for (const f of failed) console.error(`import failed: ${f}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(`import failed: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
