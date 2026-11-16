import { eq } from 'drizzle-orm';
import { db } from '../db';
import { runs, segments, socialProjects, socialTemplates } from '../db/schema';
import { arenaOf } from './arena';
import type { QcMiss, QcRounds } from './clipQcTypes';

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
    mine.map((m) => `- (${m.stage}) ${m.note}`).join('\n')
  );
}

/** Save what the user saw on a shot. Returns the shot's run and stage so the caller can check it again. */
export async function recordMiss(segmentId: string, stage: 'frame' | 'clip', note: string): Promise<{ runId: string }> {
  const text = note.replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE);
  if (text.length < 3) throw new Error('Describe what is wrong (a few words).');
  const [seg] = await db.select({ runId: segments.runId, index: segments.index }).from(segments).where(eq(segments.id, segmentId));
  if (!seg) throw new Error('Segment not found');
  if (await arenaOf(seg.runId)) throw new Error('This run is a QC test: it must find problems by itself, so nothing is reported to it.');

  const [run] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, seg.runId));
  const rounds: QcRounds = run?.q ?? {};
  const shot = seg.index + 1;
  const miss: QcMiss = { segmentId, shot, stage, note: text, at: new Date().toISOString() };
  const others = (rounds.misses ?? []).filter((m) => m.shot !== shot);
  const same = (rounds.misses ?? []).filter((m) => m.shot === shot && m.note !== text);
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
