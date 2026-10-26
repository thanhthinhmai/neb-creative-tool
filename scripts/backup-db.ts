// Database backup from the command line, for cron on a VPS:
//   npm run backup:db            dump now (kept and pruned like the app's dumps)
//   npm run backup:db -- --list  the dumps kept
// The app server also makes one a day by itself (Settings › Backup).
import { backupDb, describeMethod, dumpDir, dumpMethod, listDumps } from '../lib/backup/db';

async function main() {
  if (process.argv.includes('--list')) {
    for (const d of listDumps()) console.log(`${d.name}  ${(d.bytes / 1024 / 1024).toFixed(2)} MB`);
    return;
  }
  const { method, error } = dumpMethod();
  if (!method) throw new Error(error ?? 'pg_dump is not available.');
  console.log(`Dumping with ${describeMethod(method)} to ${dumpDir()} …`);
  const f = await backupDb('manual');
  console.log(`Saved ${f.name} (${(f.bytes / 1024 / 1024).toFixed(2)} MB)${f.warning ? ` — ${f.warning}` : ''}`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
