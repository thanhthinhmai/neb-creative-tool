import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { runs, segments } from '../db/schema';
import { clipSecondsFor } from '../providers';
import { promptWindow } from '../queue/editorOps';
import { composeReplicaMotion } from './replica';
import { CAMERA_LINE_RULE } from './motionText';
import { run as ffmpeg } from '../render/ffmpeg';
import { localPath } from '../storage';
import { isMock, structured } from './analyze';
import { notesText, qcNotesFor, runReference, shotWindow } from './clipQc';
import type { MotionRisk, ShotMotionRisk } from './clipQcTypes';
import { framesKey, motionOf, saveRounds } from '../queue/qcRounds';

/**
 * Before any clip is paid for: which shots will likely come out still next to
 * the reference, and their motion rewritten so they do not.
 *
 * Measured on the Dodgers clone (2026-10-27): the shots that came out at
 * 0.28–0.54 of the reference's motion were all short (0.8–2.7 s) and moved in
 * the reference because a loose dress swung and billowed — the very movement a
 * fitted jersey cannot make, and that the plan had rightly replaced with
 * calmer gestures. Picking another stretch of the clip afterwards could not fix
 * it: the whole 8 s clip was that still. So the motion is fixed in the words,
 * before the clip:
 *   1. every shot is rated: short (< 2 s), handheld camera, and what makes the
 *      reference move (body / product / camera / still);
 *   2. a shot whose movement comes from the product gets its motion rewritten
 *      — the same intent, with body movement of the same size and rhythm
 *      (turn, sway, bounce, hair flick, weight shift), already moving in the
 *      first frame, at real-time pace.
 * Kept in runs.qc_rounds.motionRisk with the old text, which can be put back.
 */

const SHORT_S = 2;
const MOMENTS = 6;

const RiskModel = z.object({
  shots: z.array(
    z.object({
      shot: z.number().int(),
      cause: z.enum(['body', 'product', 'camera', 'mixed', 'still']),
      handheld: z.boolean(),
      note: z.string(),
      motion: z.string().nullable(),
    }),
  ),
});

const SYSTEM = `
You prepare the clips of a product ad that copies a reference video shot for
shot, with OUR product instead of the reference's. For every shot you get the
reference at ${MOMENTS} moments (left to right), its length, and the motion text
our clip will be generated from. Clips are played at real time, so a clip
moves exactly as much as the model makes it move in the first seconds.

For each shot say:
  cause     what makes the reference move, mostly:
              body     the person's own gestures, steps, turns, hair
              product  the reference product itself moving: a loose garment
                       swinging, billowing, pulled out wide, a box opening
              camera   the camera moving (pan, push, sway)
              mixed    body and product together
              still    almost nothing moves
  handheld  true when the reference camera sways or shakes like a phone in hand
  note      one short sentence: what moves in the reference
  motion    ONLY when cause is product or mixed, and our product cannot move
            that way (see PRODUCT FACTS), or when the shot is listed TOO STILL:
            a rewritten motion text for our clip. Otherwise null.

Writing "motion":
  - Keep the shot's intent, the start pose and the end pose of the current text.
  - Replace the product's movement with BODY movement of the same size and
    rhythm: a turn of the hips or shoulders, a small bounce, a sway, a hair
    flick, a step or weight shift, a lively gesture — as much visible movement
    as the reference has, never calmer.
  - She is already moving in the very first frame; the action happens at a
    natural real-time pace from second 0 and fills the shot's length.
  - A shot under 2 seconds gets ONE main action only (a tap, a turn, a hair
    flick), carried by lively body movement — two actions in 1.5 s and the
    model finishes neither (Dodgers shot 6 tapped the chest, never the patch).
    Drop a second action of the current text rather than squeeze it in.
  - Keep every rule of the current text about the product (stays buttoned,
    hands never pull or lift the hem, logo side, nothing appears) and about the
    camera (a static camera stays static).
  - Mention an end frame ("ending in the end frame's pose") only when the shot
    has one; with no end frame, describe the final pose in words.
  - Never name a real person, team player or brand; never write "hand-held".
  - ${CAMERA_LINE_RULE}
  - English, 1–3 sentences, no timing numbers.`;

/** The reference shot at MOMENTS moments, one JPEG strip. */
async function strip(file: string, fromS: number, seconds: number, dir: string, name: string): Promise<Buffer> {
  const out = path.join(dir, `${name}.jpg`);
  await ffmpeg(['-ss', fromS.toFixed(3), '-t', seconds.toFixed(3), '-i', file, '-vf', `fps=${(MOMENTS / seconds).toFixed(4)},scale=200:-2,tile=${MOMENTS}x1:padding=2:color=white`, '-frames:v', '1', '-q:v', '4', out]);
  return readFile(out);
}

function levelOf(r: Pick<ShotMotionRisk, 'short' | 'handheld' | 'cause'>): ShotMotionRisk['level'] {
  const productMoves = r.cause === 'product' || r.cause === 'mixed';
  if (r.short && (productMoves || r.handheld)) return 'high';
  if (r.short || productMoves || r.handheld) return 'medium';
  return 'low';
}

/**
 * Rate every shot of a copied run and rewrite the motion of those that move by
 * their product. `apply`: write the rewritten motion into the shots (only those
 * without a clip yet, unless `force`). Never throws.
 */
export async function assessMotion(
  runId: string,
  opts: {
    apply?: boolean;
    force?: boolean;
    only?: number[];
    /** Shots (1-based) whose clip came out too still: rewrite their motion whatever moves the reference, with their measured motion vs the reference. */
    tooStill?: { shot: number; motion: number }[];
  } = {},
): Promise<MotionRisk | null> {
  const segs = await db.select().from(segments).where(eq(segments.runId, runId));
  segs.sort((a, b) => a.index - b.index);
  const checkedAt = new Date().toISOString();
  const key = framesKey(segs);
  const refRun = await runReference(runId).catch(() => null);
  const ref = refRun ? localPath(refRun.url) : null;
  if (!ref || !segs.length) return null;
  // Each shot against its own stretch of the reference (shotWindow): a clone that skipped shots is on its own timeline.
  const refStart = new Map(segs.map((s) => [s.id, shotWindow(s, refRun!.sameTimeline)?.startS ?? null]));
  // An older run off the reference's timeline has no shot placed in it: nothing to compare, as before.
  if (![...refStart.values()].some((v) => v != null)) return null;
  const shots = segs.filter((s) => (s.sceneUrl || s.fitToShot) && refStart.get(s.id) != null && (!opts.only || opts.only.includes(s.index + 1)));
  const rows: ShotMotionRisk[] = [];
  for (const s of shots) {
    const seconds = s.endS - s.startS;
    rows.push({
      shot: s.index + 1,
      segmentId: s.id,
      seconds: +seconds.toFixed(2),
      referenceMotion: await motionOf(ref, refStart.get(s.id)!, seconds).then((m) => (m == null ? null : +m.toFixed(2))),
      short: seconds < SHORT_S,
      handheld: false,
      cause: 'body',
      level: 'low',
      note: '',
    });
  }
  let error: string | undefined;
  if (!isMock()) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'motion-risk-'));
    try {
      const content: Anthropic.Beta.BetaContentBlockParam[] = [];
      for (const s of shots) {
        const seconds = s.endS - s.startS;
        content.push(
          { type: 'text', text: `SHOT ${s.index + 1} — ${seconds.toFixed(2)} s, ${s.endFrameUrl && s.endFrameToVideo ? 'has an end frame' : 'no end frame'}. Current motion: ${s.animationSubject || s.animationPrompt}` },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: (await strip(ref, refStart.get(s.id)!, seconds, dir, `s${s.index}`)).toString('base64') } },
        );
      }
      const notes = notesText(await qcNotesFor({ runId, index: 0 }).catch(() => ({ template: null, product: null })));
      if (notes) content.push({ type: 'text', text: notes });
      if (opts.tooStill?.length) {
        content.push({
          type: 'text',
          text:
            'TOO STILL — these shots were already generated from their current motion text and came out far stiller than the reference ' +
            `(our motion ÷ the reference's: ${opts.tooStill.map((t) => `shot ${t.shot} ${t.motion}`).join(', ')}). ` +
            'For each of them write "motion" whatever the cause, following the rules for writing motion: the same moment and intent, ' +
            'one main action, visibly lively body movement of at least the reference\'s size, already moving in the first frame.',
        });
      }
      const out = await structured<z.infer<typeof RiskModel>>({ task: 'motion-risk', system: SYSTEM, content, format: RiskModel });
      for (const o of out.shots) {
        const row = rows.find((r) => r.shot === o.shot);
        if (!row) continue;
        row.cause = o.cause;
        row.handheld = o.handheld;
        row.note = o.note;
        const asked = opts.tooStill?.some((t) => t.shot === o.shot);
        if (o.motion?.trim() && (asked || o.cause === 'product' || o.cause === 'mixed')) row.rewrittenMotion = o.motion.trim();
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  for (const row of rows) row.level = levelOf(row);

  if (opts.apply) {
    for (const row of rows) {
      const seg = segs.find((s) => s.id === row.segmentId)!;
      // A shot that already has its clip keeps its text and edit unless asked: they stay proposals.
      if (seg.videoUrl && !opts.force) continue;
      // Hand-held reference: its camera path will be put on the clip (lib/social/cameraShake.ts).
      if (row.handheld && !seg.post?.handheld) {
        await db.update(segments).set({ post: { ...(seg.post ?? {}), handheld: true } }).where(eq(segments.id, seg.id));
        row.cameraFromReference = true;
      }
      if (!row.rewrittenMotion) continue;
      row.originalMotion = seg.animationSubject || seg.animationPrompt;
      await db.update(segments).set({ animationSubject: row.rewrittenMotion, animationPrompt: await composedMotion(runId, seg, row.rewrittenMotion), updatedAt: new Date() }).where(eq(segments.id, seg.id));
    }
  }
  const risk: MotionRisk = { key, shots: rows, checkedAt, ...(error ? { error } : {}) };
  await saveRounds(runId, { motionRisk: risk }).catch(() => {});
  return risk;
}

/** The full motion prompt sent to the video model for a copied shot with this subject (as lib/queue/editorOps.ts composeFor). */
async function composedMotion(runId: string, seg: typeof segments.$inferSelect, subject: string): Promise<string> {
  const [run] = await db.select({ videoProvider: runs.videoProvider }).from(runs).where(eq(runs.id, runId));
  return composeReplicaMotion({
    subject,
    genSeconds: clipSecondsFor(run?.videoProvider, seg.genLength),
    shotSeconds: seg.endS - seg.startS,
    cameraFixed: Boolean(seg.cameraFixed),
    hasPerson: seg.shotType === 'character',
    used: promptWindow(seg, run?.videoProvider),
  });
}

/** Put a shot's motion back to what it was before it was rewritten. */
export async function restoreMotion(runId: string, segmentId: string): Promise<boolean> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  const { loadRun } = await import('../queue/qcRounds');
  const { run } = await loadRun(runId);
  const row = run?.qcRounds?.motionRisk?.shots.find((r) => r.segmentId === segmentId);
  if (!seg || !row?.originalMotion) return false;
  await db.update(segments).set({ animationSubject: row.originalMotion, animationPrompt: await composedMotion(runId, seg, row.originalMotion), updatedAt: new Date() }).where(eq(segments.id, segmentId));
  return true;
}
