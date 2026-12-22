import { sql } from 'drizzle-orm';
import { db } from '../db';

/**
 * How a worker takes work, with SELECT ... FOR UPDATE SKIP LOCKED so several
 * workers can share one database and nothing is picked up twice. Its own
 * module so the tests exercise the exact statements the worker runs.
 *
 * A worker never takes the test harness's work. The suites create queued runs
 * and jobs under their own brand and drive them with MOCK providers in their
 * own process; a real worker running at the same time (they usually are) would
 * otherwise race to claim them and run them against the real vendors — real
 * money spent on test fixtures. Tests claim their own rows by id, which is the
 * only way past this filter.
 */

const HARNESS = sql`(SELECT id FROM brands WHERE slug = 'e2e-harness')`;

/**
 * The oldest queued job that may start now. A worker runs several jobs at once
 * (WORKER_JOBS), so two rules keep them apart: never two jobs of one shot at a
 * time, and a run's export waits while any shot of that run is still being made.
 * And a job waits while its run is being made (a worker runs videos beside jobs).
 */
export async function claimJob(): Promise<string | null> {
  const rows = await db.execute<{ id: string }>(sql`
    UPDATE jobs SET status = 'running', started_at = now()
    WHERE id = (
      SELECT q.id FROM jobs q
      WHERE q.status = 'queued'
        AND q.brand_id NOT IN ${HARNESS}
        AND NOT EXISTS (
          SELECT 1 FROM jobs r
          WHERE r.status = 'running'
            AND (
              (q.segment_id IS NOT NULL AND r.segment_id = q.segment_id)
              OR (q.kind = 'render_export' AND r.run_id = q.run_id)
              OR (r.kind = 'render_export' AND r.run_id = q.run_id)
            )
        )
        AND NOT EXISTS (SELECT 1 FROM runs x WHERE x.id = q.run_id AND x.status = 'running')
      ORDER BY q.created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id
  `);
  return rows.rows[0]?.id ?? null;
}

/**
 * A new run ('queued') or one a human approved at the frame review
 * ('approved'). The status it was claimed FROM decides what runs: a new run
 * starts at the voiceover, an approved one only makes what is still missing.
 * The CTE is what returns that previous status — RETURNING on the UPDATE alone
 * would only ever say 'running'. A run waits while a job of its own is queued or
 * running (a remake of one of its shots), so the two never make the same shot.
 */
export type RunClaim = {
  id: string;
  /**
   * start   a new run, from the voiceover
   * frames  approved at a plan-only review (awaiting_prompt_review): draw the
   *         frames, then stop again for the frame review
   * videos  approved at the frame review: make what is still missing
   */
  resume: 'start' | 'frames' | 'videos';
};

export async function claimRun(
  /** Tests only: claim this run and no other, so a test never takes real work. */
  onlyId?: string,
): Promise<RunClaim | null> {
  const rows = await db.execute<{ id: string; prev: string }>(sql`
    WITH picked AS (
      SELECT id, status FROM runs
      WHERE status IN ('queued', 'approved', 'approved_plan')
        AND (
          id = ${onlyId ?? null}::uuid
          OR (${onlyId ?? null}::uuid IS NULL AND brand_id NOT IN ${HARNESS})
        )
        AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.run_id = runs.id AND j.status IN ('queued', 'running'))
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    UPDATE runs SET status = 'running', started_at = coalesce(runs.started_at, now()), updated_at = now()
    FROM picked
    WHERE runs.id = picked.id
    RETURNING runs.id, picked.status AS prev
  `);
  const row = rows.rows[0];
  if (!row) return null;
  const resume = row.prev === 'approved' ? 'videos' : row.prev === 'approved_plan' ? 'frames' : 'start';
  return { id: row.id, resume };
}
