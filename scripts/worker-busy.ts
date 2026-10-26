// Is a worker in the middle of something? Used by deploy\windows\update.ps1
// before it restarts the worker (a restart mid-job would cut a generation short).
// Prints what each live worker is doing; exit code 2 when one is busy.
import { and, gt, isNotNull } from 'drizzle-orm';
import { db } from '../lib/db';
import { workers } from '../lib/db/schema';

async function main() {
  const live = await db
    .select({ id: workers.id, busyWith: workers.busyWith })
    .from(workers)
    .where(and(isNotNull(workers.busyWith), gt(workers.beatAt, new Date(Date.now() - 2 * 60_000))));
  for (const w of live) console.log(`${w.id}: ${w.busyWith}`);
  process.exit(live.length ? 2 : 0);
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
