/** Smoke test of the autopilot's QC agent review on one run: try-review.ts <runId> [gens=0] [stage=clip|frame]. Nothing runs after it. */
import { eq } from 'drizzle-orm';
import { db } from '../../lib/db';
import { runs } from '../../lib/db/schema';
import { startAgentReview } from '../../lib/social/qcReview';
(async () => {
  const runId = process.argv[2];
  const gens = Number(process.argv[3] ?? 0);
  const stage = process.argv[4] === 'frame' ? 'frame' : 'clip';
  await new Promise<void>((resolve) => void startAgentReview(runId, gens, async () => resolve(), stage));
  const [r] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, runId));
  console.log(JSON.stringify(stage === 'frame' ? r?.q?.agentFrameReview : r?.q?.agentReview, null, 2));
  process.exit(0);
})();
