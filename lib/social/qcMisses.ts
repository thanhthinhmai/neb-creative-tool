import { eq } from 'drizzle-orm';
import { db } from '../db';
import { runs, segments, socialProjects, socialTemplates } from '../db/schema';
import { arenaOf } from './arena';
import type { Box, QcMiss, QcRounds } from './clipQcTypes';

/**
 * Problems the user saw on a shot that its check had passed. Each one is kept
 * on the run (runs.qc_rounds.misses) and told to every later check of that
 * shot, so a new take is looked at for it first; on a template run it is also
 * added to that shot's template notes, so the next clone is checked for it
 * too. Then the shot is checked again (lib/queue/editorOps.ts recheckClip,
 * lib/social/clipQc.ts recheckFrames). Nothing is redrawn or regenerated here.
 */

const MAX_NOTE = 400;
const MAX_PER_SHOT = 6;

/** The problems reported on one shot (0-based index), as the checks are told them; null when none. */
export async function missesText(runId: string, index: number, stage: 'frame' | 'clip'): Promise<string | null> {
  const [run] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, runId));
  // A clip shows what its frame showed: a frame problem is looked for in the clip too.
  const mine = (run?.q?.misses ?? []).filter((m) => m.shot === index + 1 && (stage === 'clip' || m.stage === 'frame'));
  if (!mine.length) return null;
  return (
    'USER-REPORTED (problems the user saw on this shot that an earlier check missed — look for each first):\n' +
    mine.map((m) => `- (${m.stage}${m.region ? `, ${m.region.frame} frame, ${placeOf(m.region.box)}` : ''}) ${m.note}`).join('\n')
  );
}

/** Where a box sits in the frame, in words the checks and the image model read. */
export function placeOf(b: Box): string {
  const p = (v: number) => Math.round(v * 100);
  return `the area from ${p(b.x0)}% to ${p(b.x1)}% across and ${p(b.y0)}% to ${p(b.y1)}% down the frame`;
}

/** A box the client sent, when it is one (fractions inside the frame, not a dot); else null. */
export function cleanBox(raw: unknown): Box | null {
  const b = raw as Partial<Box> | null;
  if (!b || typeof b !== 'object') return null;
  const v = [b.x0, b.y0, b.x1, b.y1].map(Number);
  if (!v.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) return null;
  const [x0, y0, x1, y1] = [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])];
  if (x1 - x0 < 0.01 || y1 - y0 < 0.01) return null;
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return { x0: r(x0), y0: r(y0), x1: r(x1), y1: r(y1) };
}

type BoxedMiss = QcMiss & { region: NonNullable<QcMiss['region']> };

/** The boxed problems reported on one shot's frames (0-based index), oldest first. */
export async function regionMisses(runId: string, index: number): Promise<BoxedMiss[]> {
  const [run] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, runId));
  return (run?.q?.misses ?? []).filter((m): m is BoxedMiss => m.shot === index + 1 && Boolean(m.region));
}

/**
 * The frame problems the user reported on a shot — boxed ones with where they
 * are — as a fix list for its next redraw (editorOps redraw → drawReplicaFrames).
 * Null when none.
 */
export async function frameFixText(runId: string, index: number): Promise<string | null> {
  const [run] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, runId));
  const mine = (run?.q?.misses ?? []).filter((m) => m.shot === index + 1 && m.stage === 'frame');
  if (!mine.length) return null;
  return (
    'A reviewer marked these mistakes on the previous drawing of this frame — do not repeat them:\n' +
    mine.map((m) => `- ${m.region ? `In ${placeOf(m.region.box)}${m.region.frame === 'end' ? ' of the end frame' : ''}: ` : ''}${m.note}`).join('\n')
  );
}

/** Save what the user saw on a shot. Returns the shot's run and stage so the caller can check it again. */
export async function recordMiss(segmentId: string, stage: 'frame' | 'clip', note: string, region?: QcMiss['region']): Promise<{ runId: string }> {
  const text = note.replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE);
  if (text.length < 3) throw new Error('Describe what is wrong (a few words).');
  const [seg] = await db.select({ runId: segments.runId, index: segments.index }).from(segments).where(eq(segments.id, segmentId));
  if (!seg) throw new Error('Segment not found');
  if (await arenaOf(seg.runId)) throw new Error('This run is a QC test: it must find problems by itself, so nothing is reported to it.');

  const [run] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, seg.runId));
  const rounds: QcRounds = run?.q ?? {};
  const shot = seg.index + 1;
  const miss: QcMiss = { segmentId, shot, stage, note: text, at: new Date().toISOString(), ...(region ? { region } : {}) };
  const others = (rounds.misses ?? []).filter((m) => m.shot !== shot);
  // The same note on the same area replaces the old one. Compared field by field: jsonb hands
  // the box back with its keys sorted (x0,x1,y0,y1), so JSON.stringify never matched it.
  const where = (r: QcMiss['region'] | undefined) => (r ? `${r.frame}|${r.box.x0},${r.box.y0},${r.box.x1},${r.box.y1}` : '');
  const same = (rounds.misses ?? []).filter((m) => m.shot === shot && (m.note !== text || where(m.region) !== where(region)));
  const misses = [...others, ...[...same, miss].slice(-MAX_PER_SHOT)];
  await db.update(runs).set({ qcRounds: { ...rounds, misses } }).where(eq(runs.id, seg.runId));

  // A template run: the next clone of this template is checked for it as well.
  const [project] = await db
    .select({ templateId: socialProjects.templateId })
    .from(socialProjects)
    .where(eq(socialProjects.runId, seg.runId));
  if (project?.templateId) {
    const [t] = await db.select({ shots: socialTemplates.shots }).from(socialTemplates).where(eq(socialTemplates.id, project.templateId));
    const target = t ? [...t.shots].sort((a, b) => a.index - b.index)[seg.index] : null;
    if (t && target) {
      const line = `Missed by the check before (${stage}): ${text}`;
      const had = target.qcNotes?.trim() ?? '';
      if (!had.includes(text)) {
        const next = (had ? `${had}\n${line}` : line).slice(-2000);
        await db
          .update(socialTemplates)
          .set({ shots: t.shots.map((s) => (s.index === target.index ? { ...s, qcNotes: next } : s)) })
          .where(eq(socialTemplates.id, project.templateId));
      }
    }
  }
  return { runId: seg.runId };
}
