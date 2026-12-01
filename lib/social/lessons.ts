import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { profileDir } from '../browser/chrome';
import { db } from '../db';
import { jobs, runs, segments, socialProjects, socialTemplates } from '../db/schema';
import { saveRounds } from '../queue/qcRounds';
import { isMock, structured } from './analyze';
import { arenaOf } from './arena';
import type { RunLessons } from './clipQcTypes';

/**
 * What a finished video teaches the next one. Once a run is delivered, Claude
 * reads what went wrong on each shot (the app's frame and clip checks, take by
 * take), what fixed it (the auto-fix's approaches, the QC agent's notes) and
 * the words the shot ended with, and writes short lessons:
 *
 *   avoid  what a shot's instructions must state from the start so the
 *          mistake is not made (a rewrite that fixed it, said generally):
 *          on a template run it goes into that shot's template notes, which
 *          the next adaptation reads (lib/social/analyze.ts adaptTemplate)
 *          as well as the checks.
 *   check  a defect the QC agent found that the app's checks passed: into
 *          the shot's template notes, so the next clone's checks look for it
 *          (as a miss the user reports does, lib/social/qcMisses.ts).
 *   general  a lesson about the video or image model itself, not this
 *          template: logged to qc-lessons.jsonl for the code (veoRisks,
 *          the checks) to take up.
 *
 * Lessons are about the shot and the models, never about one product: a
 * colour or a player's number written into a template would pull the next
 * product wrong. The user can edit or delete them with the shot's QC notes.
 * A QC arena run teaches nothing (its arms must stay comparable).
 */

const MAX_NOTES = 2000;

const LessonsModel = z.object({
  shots: z.array(
    z.object({
      shot: z.number().int().describe('Shot number, from 1.'),
      kind: z.enum(['avoid', 'check']),
      stage: z.enum(['frame', 'clip']),
      note: z.string().describe('One or two short sentences, general (no colours, names, numbers or team of this product).'),
    }),
  ),
  general: z.array(z.string()).describe('Lessons about the image or video model itself that hold beyond this template; usually empty.'),
  report: z.string().describe('Three to six short lines for the owner: what the checks missed, what fixed what, what wasted generations.'),
});

const SYSTEM = `You read how one short product video was made — shot by shot, what the app's automatic checks found take after take, what was done to fix it, what the QC agent changed and still saw — and write lessons so the NEXT video made from the same template (same reference shots, another product) does not make the same mistakes.

Write a lesson only where the record shows one:
- avoid: a mistake that took more than one take and was fixed by new words (a rewrite, the agent's redraw or regenerate with new words). Say what the shot's instructions must state from the start, generally: "the reference frame shows a sleeveless vest — the picture must state the product's own sleeves and say NOT to copy the vest's armholes"; "the lift must finish by two-thirds of the shot and hold still, sharp, both hands in frame". stage = frame for the picture, clip for the motion.
- check: a defect the QC agent found (or still saw) that the app's checks had passed. Say what to look for: "the year on the small patch comes out blurred or garbled — crop it and read it".
- general: something about the image or video model that would hold for any template (e.g. "Veo spins a hanging garment asked to turn a little"). Usually none.

Rules:
- Never product-specific: no colours, team, player, name, number, brand or fabric of THIS product — the next product is different. Speak of "the product", "the lettering on the back", "the small patch".
- At most two lessons per shot. None for a shot that came out right first time, or whose trouble was a one-off glitch (an account error, a refusal fixed by dropping a name).
- Nothing the notes already say (EXISTING NOTES).
- report: plain, for the owner.`;

type Seg = typeof segments.$inferSelect;

function issues(list: { kind: string; severity: string; note: string }[] | null | undefined): string {
  const bad = (list ?? []).filter((i) => i.severity === 'severe');
  return bad.length ? bad.map((i) => `[${i.kind}] ${i.note}`).join('; ').slice(0, 400) : 'no severe finding';
}

function shotRecord(seg: Seg, segJobs: (typeof jobs.$inferSelect)[], notes: string | null): string | null {
  const lines: string[] = [];
  const frames = (seg.frameHistory ?? []).slice().reverse();
  for (const [k, f] of frames.entries()) lines.push(`  frame take ${k + 1}: ${issues(f.frameQc?.issues)}`);
  const clips = (seg.videoHistory ?? []).slice().reverse();
  for (const [k, c] of clips.entries()) lines.push(`  clip take ${k + 1}: ${issues(c.qc?.issues)}${c.motion ? ` — motion was: "${c.motion.slice(0, 300)}"` : ''}`);
  const fixes = segJobs
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((j) => {
      const af = j.payload?.autoFix as { approach?: string; reason?: string } | undefined;
      const by = af?.approach ? `auto-fix ${af.approach}` : typeof j.payload?.note === 'string' ? String(j.payload.note).slice(0, 60) : 'by hand';
      return `${by} (${j.status}${j.error ? `: ${String(j.error).slice(0, 80)}` : ''})${af?.reason ? ` for: ${af.reason.slice(0, 160)}` : ''}`;
    });
  if (!lines.length && !fixes.length) return null;
  return [
    `SHOT ${seg.index + 1}`,
    ...lines,
    fixes.length ? `  fixes, in order: ${fixes.join(' | ')}` : '',
    `  final frame: ${issues(seg.frameQc?.issues)}; final clip: ${seg.videoUrl ? issues(seg.qc?.issues) : 'none'}`,
    `  final picture words: "${(seg.frameSubject || seg.framePrompt || '').slice(0, 600)}"`,
    `  final motion words: "${(seg.animationSubject || seg.animationPrompt || '').slice(0, 600)}"`,
    notes ? `  EXISTING NOTES: ${notes.slice(0, 600)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Learn from a delivered run (once per run). Returns the lessons, or null when there was nothing to learn. */
export async function learnFromRun(runId: string, opts: { force?: boolean; dry?: boolean } = {}): Promise<RunLessons | null> {
  if (isMock() || (await arenaOf(runId))) return null;
  // dry: computed and returned, nothing written (scripts/learn-run.ts).
  const [run] = await db.select({ name: runs.name, q: runs.qcRounds }).from(runs).where(eq(runs.id, runId));
  if (!run || (run.q?.lessons && !opts.force && !opts.dry)) return run?.q?.lessons ?? null;
  const segs = (await db.select().from(segments).where(eq(segments.runId, runId))).sort((a, b) => a.index - b.index);
  const segJobs = await db.select().from(jobs).where(and(eq(jobs.runId, runId), inArray(jobs.kind, ['regenerate_segment'])));
  const [project] = await db.select({ templateId: socialProjects.templateId }).from(socialProjects).where(eq(socialProjects.runId, runId));
  const [template] = project?.templateId ? await db.select().from(socialTemplates).where(eq(socialTemplates.id, project.templateId)) : [];
  const tplShots = template ? [...template.shots].sort((a, b) => a.index - b.index) : [];

  const records = segs.map((g) => shotRecord(g, segJobs.filter((j) => j.segmentId === g.id), tplShots[g.index]?.qcNotes ?? null)).filter(Boolean) as string[];
  const agent = [run.q?.agentFrameReview?.note ? `QC AGENT ON THE FRAMES: ${run.q.agentFrameReview.note}` : '', run.q?.agentReview?.note ? `QC AGENT ON THE CLIPS: ${run.q.agentReview.note}` : ''].filter(Boolean);
  if (!records.length && !agent.length) return null;

  const out = await structured<z.infer<typeof LessonsModel>>({
    task: 'lessons',
    system: SYSTEM,
    content: [{ type: 'text', text: [`VIDEO: ${run.name}`, ...records, ...agent].join('\n\n') }],
    format: LessonsModel,
  });
  const shots = out.shots.filter((l) => l.shot >= 1 && l.shot <= segs.length && l.note.trim()).map((l) => ({ ...l, note: l.note.trim().slice(0, 400) }));
  const lessons: RunLessons = { at: new Date().toISOString(), shots, general: out.general.map((g) => g.trim()).filter(Boolean), report: out.report.trim(), templateId: template?.id ?? null };

  if (opts.dry) return lessons;
  // Into the template's shot notes: the next adaptation and the next checks read them.
  if (template && shots.length) {
    const fresh = await db.select({ shots: socialTemplates.shots }).from(socialTemplates).where(eq(socialTemplates.id, template.id));
    const day = lessons.at.slice(0, 10);
    const current = fresh[0]?.shots ?? template.shots;
    const order = [...current].sort((a, b) => a.index - b.index).map((s) => s.index);
    const next = current.map((s) => {
      const mine = shots.filter((l) => l.shot === order.indexOf(s.index) + 1);
      if (!mine.length) return s;
      let notes = s.qcNotes?.trim() ?? '';
      for (const l of mine) {
        if (notes.includes(l.note)) continue;
        const line = l.kind === 'avoid' ? `Avoid (${l.stage}, learned ${day}): ${l.note}` : `Check (${l.stage}, the app's check missed it ${day}): ${l.note}`;
        notes = notes ? `${notes}\n${line}` : line;
      }
      return { ...s, qcNotes: notes.slice(-MAX_NOTES) };
    });
    await db.update(socialTemplates).set({ shots: next }).where(eq(socialTemplates.id, template.id));
  }
  if (lessons.general.length) {
    const file = path.join(path.dirname(profileDir('flow')), 'qc-lessons.jsonl');
    await appendFile(file, lessons.general.map((g) => JSON.stringify({ at: lessons.at, runId, run: run.name, lesson: g })).join('\n') + '\n').catch(() => {});
  }
  await saveRounds(runId, { lessons });
  console.log(`[lessons] ${run.name}: ${shots.length} shot lesson(s)${template ? ' into the template' : ''}, ${lessons.general.length} general`);
  return lessons;
}
