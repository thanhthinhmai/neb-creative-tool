import { eq } from 'drizzle-orm';
import { db } from '../db';
import { socialProjects } from '../db/schema';

/**
 * Where a run belongs: a Social clone (its runs are marked voiceId "social")
 * goes back to its Social project, a script ad to Script → Ads. The run page
 * and the editor said "VSL" and sent every Social run back to /vsl.
 */
export async function runHome(run: { id: string; voiceId: string }): Promise<{ kind: 'social' | 'vsl'; href: string }> {
  if (run.voiceId !== 'social') return { kind: 'vsl', href: '/videos?kind=vsl' };
  const [p] = await db.select({ id: socialProjects.id }).from(socialProjects).where(eq(socialProjects.runId, run.id));
  return { kind: 'social', href: p ? `/social/${p.id}` : '/videos?kind=social' };
}
