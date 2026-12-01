/**
 * Measured camera move (lib/social/cameraMove.ts) beside what the analysis (Claude)
 * said, for the reference shots of recent Social projects. Read-only.
 *   npx tsx --env-file=.env.local scripts/try-camera-move.ts [limit]
 */
import { desc } from 'drizzle-orm';
import { db } from '../lib/db';
import { socialProjects } from '../lib/db/schema';
import { localPath } from '../lib/storage';
import { cameraMotionOf } from '../lib/social/cameraMove';

async function main() {
  const limit = Number(process.argv[2] ?? 6);
  const rows = await db.select().from(socialProjects).orderBy(desc(socialProjects.createdAt)).limit(400);
  const seen = new Set<string>();
  let done = 0;
  for (const p of rows) {
    if (done >= limit) break;
    const a = p.analysis as { shots?: { index: number; cameraMove: string; cameraStill: boolean; motionAmount: string }[]; detected?: { index: number; startS: number; endS: number }[] } | null;
    const file = localPath(p.referenceVideoUrl);
    if ((a as { summary?: string } | null)?.summary?.startsWith("Mock") || !a?.shots?.length || !a.detected?.length || !file || seen.has(p.referenceVideoUrl)) continue;
    seen.add(p.referenceVideoUrl);
    done++;
    console.log(`\n== ${p.name} (${p.referenceVideoUrl})`);
    for (const d of a.detected) {
      const s = a.shots.find((x) => x.index === d.index);
      const m = await cameraMotionOf(file, d.startS, d.endS).catch((e) => ({ kind: 'error', description: String(e) }) as never);
      const flag = s && m && s.cameraStill && m.kind !== 'static' ? '  << measured move, analysis said still' : '';
      console.log(`shot ${d.index} ${(d.endS - d.startS).toFixed(2)}s | claude: ${s?.cameraStill ? 'STILL' : 'moves'} "${s?.cameraMove}" (${s?.motionAmount}) | measured: ${m ? `${m.kind} z${m.zoom} x${m.panX} y${m.panY} c${m.consistency}` : 'n/a'}${flag}`);
    }
  }
  process.exit(0);
}
void main();
