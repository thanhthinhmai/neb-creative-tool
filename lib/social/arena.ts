import { asc, eq } from 'drizzle-orm';
import { db } from '../db';
import { characters, jobs, projects, runs, segments, socialProjects } from '../db/schema';
import type { QcArena, QcRounds } from './clipQcTypes';

/**
 * QC arena: one product made three times from the same start, each finished by
 * a different QC with nobody watching, to see which one delivers the best video.
 *
 *   base   the shared start: frames drawn once, then copied; nothing fixes it
 *   app    the app's own checks + auto-fix/autopilot (lib/queue/autoFix.ts)
 *   skill  a fresh Claude Code session following .claude/skills/social-qc
 *   agent  the in-app QC agent (lib/social/qcAgent.ts)
 *
 * Every arm runs isolated: no template QC notes, no reported misses, nothing
 * learned from another run is told to its checks (qcNotesFor), and nothing it
 * finds is written back for later runs (recordMiss). Every arm has the same
 * limit: `maxGens` generations (frame redraws + clips) per shot after the start.
 * The state lives in runs.qc_rounds.arena.
 */

export const ARENA_ARMS = ['app', 'skill', 'agent'] as const;
export type ArenaArm = QcArena['arm'];

export async function arenaOf(runId: string): Promise<QcArena | null> {
  const [run] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, runId));
  return run?.q?.arena ?? null;
}

type Job = typeof jobs.$inferSelect;
/** A generation that counts: queued, running or reached the vendor (a refunded failure does not). */
const counts = (j: Job) => j.kind === 'regenerate_segment' && j.status !== 'cancelled' && !(j.status === 'failed' && j.vendorCalls === 0);

/** Generations made for one shot since the arena started. */
export async function gensUsed(segmentId: string): Promise<number> {
  const rows = await db.select().from(jobs).where(eq(jobs.segmentId, segmentId));
  return rows.filter(counts).length;
}

/** Refuse a generation past the arena's limit (lib/queue/editorOps.ts enqueueRegenerate). */
export async function assertArenaGen(runId: string, segmentId: string, index: number): Promise<void> {
  const arena = await arenaOf(runId);
  if (!arena || arena.arm === 'base') return;
  const used = await gensUsed(segmentId);
  if (used >= arena.maxGens) throw new Error(`Out of tries: shot ${index + 1} has used all ${arena.maxGens} generations allowed in this test.`);
}

/** Mark a run as part of an arena (written before anything can sweep it). */
export async function markArena(runId: string, arena: Omit<QcArena, 'startedAt'> & { startedAt?: string }): Promise<void> {
  const [row] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, runId));
  const next: QcRounds = { ...(row?.q ?? {}), arena: { startedAt: new Date().toISOString(), ...arena } };
  await db.update(runs).set({ qcRounds: next }).where(eq(runs.id, runId));
}

/**
 * Copy the base run (at its frame review) into one arm: same frames, same
 * checks, same prompts; the copy's own history starts empty. Files are shared,
 * never overwritten (every new take is a new file). Returns the new run id.
 */
export async function forkForArm(baseRunId: string, arm: Exclude<ArenaArm, 'base'>, maxGens: number, opts: { group?: string; autoFix?: boolean } = {}): Promise<string> {
  const [source] = await db.select().from(runs).where(eq(runs.id, baseRunId));
  if (!source) throw new Error('Base run not found');
  const base = source.qcRounds?.arena;
  if (!base || base.arm !== 'base') throw new Error('Not an arena base run');
  if (source.status !== 'awaiting_frame_review') throw new Error(`The base run is ${source.status}, not at its frame review yet.`);

  const [project] = await db.select().from(projects).where(eq(projects.runId, baseRunId));
  const [social] = await db.select().from(socialProjects).where(eq(socialProjects.runId, baseRunId));
  const segs = await db.select().from(segments).where(eq(segments.runId, baseRunId)).orderBy(asc(segments.index));
  const chars = await db.select().from(characters).where(eq(characters.runId, baseRunId));

  const { id: _id, createdAt: _c, updatedAt: _u, shareToken: _s, review: _r, actualUsd: _a, ...rest } = source;
  void _id; void _c; void _u; void _s; void _r; void _a;
  const rounds: QcRounds = {
    // The base's frame checks and motion risk carry over; nothing else.
    motionRisk: source.qcRounds?.motionRisk ?? null,
    arena: { group: opts.group ?? base.group, arm, maxGens, baseRunId, autoFix: opts.autoFix ?? true, startedAt: new Date().toISOString() },
  };
  const [copy] = await db
    .insert(runs)
    .values({ ...rest, name: `${source.name.replace(/ · QC base$/, '')} · QC ${arm}`, status: 'awaiting_frame_review', qcRounds: rounds, error: null })
    .returning({ id: runs.id });

  if (chars.length) await db.insert(characters).values(chars.map(({ id: _x, runId: _y, ...c }) => (void _x, void _y, { ...c, runId: copy.id })));
  await db.insert(segments).values(segs.map(({ id: _x, runId: _y, updatedAt: _z, ...s }) => (void _x, void _y, void _z, { ...s, runId: copy.id, frameHistory: [], videoHistory: [], attempts: 0 })));
  if (project) {
    const { id: _x, runId: _y, exportUrl: _e, exportedAt: _t, exportSpeed: _sp, updatedAt: _z, ...p } = project;
    void _x; void _y; void _e; void _t; void _sp; void _z;
    await db.insert(projects).values({ ...p, runId: copy.id }).onConflictDoNothing();
  }
  if (social) {
    const { id: _x, createdAt: _c2, updatedAt: _u2, ...sp } = social;
    void _x; void _c2; void _u2;
    // Its template's notes stay unread: qcNotesFor skips them on arena runs.
    await db.insert(socialProjects).values({ ...sp, name: `${social.name} · QC ${arm}`, runId: copy.id });
  }
  return copy.id;
}

/** Arena runs of a group, by arm. */
export async function arenaRuns(group: string): Promise<{ id: string; arm: ArenaArm; status: string; name: string }[]> {
  const rows = await db.select({ id: runs.id, status: runs.status, name: runs.name, q: runs.qcRounds }).from(runs);
  return rows
    .filter((r) => r.q?.arena?.group === group)
    .map((r) => ({ id: r.id, arm: r.q!.arena!.arm, status: r.status, name: r.name }));
}

export const isArenaFix = (arena: QcArena | null | undefined) => Boolean(arena && arena.arm !== 'app');
