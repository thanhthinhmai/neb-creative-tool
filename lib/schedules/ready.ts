import { and, eq } from 'drizzle-orm';
import { db } from '../db';
import { schedules } from '../db/schema';
import { READY_DEFAULT, type ScanConfig } from './types';

/**
 * How many videos Trends keeps ready to clone (lib/sales/watch.ts), 0 = none: as the enabled scan
 * schedules that search the keywords say, the most when they differ; the default without one.
 */
export async function readyKept(brandId: string): Promise<number> {
  const rows = await db.select({ config: schedules.config }).from(schedules).where(and(eq(schedules.brandId, brandId), eq(schedules.kind, 'scan'), eq(schedules.enabled, true)));
  return mostReady(rows.map((r) => r.config as unknown as Partial<ScanConfig>));
}

/** Pure part of readyKept. One saved before there was a choice counts as the default. */
export function mostReady(configs: Partial<ScanConfig>[]): number {
  const said = configs.filter((c) => c.terms).map((c) => c.ready ?? READY_DEFAULT);
  return said.length ? Math.max(...said) : READY_DEFAULT;
}
