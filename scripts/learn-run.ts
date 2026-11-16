/**
 * What a run teaches the next one (lib/social/lessons.ts).
 *   npx tsx --env-file=.env.local scripts/learn-run.ts <runId>          dry run: prints, writes nothing
 *   npx tsx --env-file=.env.local scripts/learn-run.ts <runId> --write  saves to the run and its template
 */
import { learnFromRun } from '../lib/social/lessons';
(async () => {
  const runId = process.argv[2];
  const write = process.argv.includes('--write');
  const l = await learnFromRun(runId, write ? { force: true } : { dry: true });
  console.log(l ? JSON.stringify(l, null, 2) : 'nothing to learn (or a QC arena run)');
  process.exit(0);
})();
