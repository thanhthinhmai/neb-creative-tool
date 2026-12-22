import { execFile } from 'node:child_process';
import { fallbackFor, readAutoFixSettings } from '../settings/autoFix';
import { getSetting } from '../settings/general';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { jobs, projects, runs, segments, socialProjects } from '../db/schema';
import type { AgentKit, KitTool, ToolImage, ToolOutput } from '../flo/kit';
import { editClip, enqueueExport, enqueueRegenerate, flowCreditsOf, recheckClip, restoreClip, restoreFrames } from '../queue/editorOps';
import { autoFixStoppedByUser } from '../queue/qcRounds';
import { flowCapProblem, keepShot } from '../queue/autoFix';
import { run as ffmpeg } from '../render/ffmpeg';
import { envFile, resourcesDir } from '../paths';
import { localPath } from '../storage';
import { arenaOf, gensUsed, markArena } from './arena';
import { exportReference, recheckFrames } from './clipQc';
import { RECUT_SPEED, type ClipQc, type FrameQc, type ShotVerdict } from './clipQcTypes';
import { checkExport } from './exportQc';

const exec = promisify(execFile);

/**
 * The in-app QC agent: finishes one Social run by itself — looks at every
 * frame and clip against the reference video and the product photos, fixes
 * what is wrong (redraw, regenerate, cut the clip again, put back a better
 * take), exports and checks the export, then says it is finished.
 *
 * Flo's engine (lib/flo/kit.ts), run headless by scripts/qc-arena.ts. Its
 * pictures are the social-qc skill's sheets (.claude/skills/social-qc/scripts/qc.ts)
 * plus full-size crops; its fixes are the editor's own operations, so every
 * generation is an ordinary charged regeneration, limited per shot in a QC
 * arena (lib/social/arena.ts).
 */

/**
 * How look_shots runs the sheets script, with this process's Node and env (the
 * child inherits DATABASE_URL and the rest, so no env file is needed):
 *   desktop app  desktop/dist/qc-sheets.cjs (desktop/build.mjs) — it has no tsx
 *                and no .claude folder; ELECTRON_RUN_AS_NODE is already set
 *   web / dev    the skill's qc.ts through tsx, plus .env.local when it exists
 */
export function sheetsCommand(args: string[]): { cmd: string[]; cwd: string } {
  const root = resourcesDir();
  const bundled = path.join(root, 'desktop', 'dist', 'qc-sheets.cjs');
  if (process.env.APP_DATA_DIR && existsSync(bundled)) return { cmd: [bundled, ...args], cwd: root };
  const env = envFile();
  const script = path.join(root, '.claude', 'skills', 'social-qc', 'scripts', 'qc.ts');
  return { cmd: [path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), ...(existsSync(env) ? [`--env-file=${env}`] : []), script, ...args], cwd: root };
}
const BUSY = ['queued', 'frame_working', 'video_working'];
const WAIT_MAX_MS = 2 * 60 * 1000;
const POLL_MS = 10_000;

type Seg = typeof segments.$inferSelect;

const fmt = (n: number | null | undefined, d = 2) => (n == null ? '–' : n.toFixed(d));

function issuesText(qc: FrameQc | ClipQc | null | undefined): string {
  if (!qc) return 'not checked';
  if (qc.error) return `check failed: ${qc.error}`;
  if (!qc.issues.length) return `${qc.verdict}, no findings`;
  return `${qc.verdict}: ` + qc.issues.map((i) => `[${i.severity} ${i.kind}] ${i.note}`).join(' | ');
}

async function load(runId: string) {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId));
  if (!run) throw new Error('Run not found');
  const segs = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index));
  return { run, segs };
}

/**
 * A generation that would pass the run's Flow credit limit (Settings › QC &
 * auto-fix › Flow credits per run, counted with the auto-fix's takes) is
 * refused, with the same words the auto-fix stops with.
 */
async function refuseOverFlowCap(
  seg: Seg,
  run: { id: string; imageProvider: string | null; videoProvider: string | null },
  opts: Parameters<typeof flowCreditsOf>[2],
): Promise<void> {
  const problem = await flowCapProblem(run.id, flowCreditsOf(seg, run, opts));
  if (problem) throw new Error(`Refused: ${problem}. Use the free fixes (edit_clip, restore_take) or keep the shot as it is.`);
}

function shotOf(segs: Seg[], n: unknown): Seg {
  const i = Number(n) - 1;
  const seg = segs[i];
  if (!seg) throw new Error(`There is no shot ${n}: shots are 1–${segs.length}.`);
  return seg;
}

/** A picture for the model, shrunk to at most `max` px wide. */
async function picture(file: string, max = 1600): Promise<ToolImage> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qca-'));
  try {
    const out = path.join(dir, 'p.jpg');
    await ffmpeg(['-i', file, '-vf', `scale='min(${max},iw)':-2`, '-frames:v', '1', '-q:v', '4', out]);
    return { mediaType: 'image/jpeg', data: (await readFile(out)).toString('base64') };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function status(runId: string): Promise<string> {
  const { run, segs } = await load(runId);
  const arena = run.qcRounds?.arena ?? null;
  const [proj] = await db.select().from(projects).where(eq(projects.runId, runId));
  const busyJobs = await db
    .select({ id: jobs.id, kind: jobs.kind, segmentId: jobs.segmentId, status: jobs.status })
    .from(jobs)
    .where(and(eq(jobs.runId, runId), inArray(jobs.status, ['queued', 'running'])));
  const lines = [
    `Run "${run.name}" — status ${run.status} (awaiting_frame_review = frames drawn, no clips yet; approved/video stage = clips being made; ready = clips made).`,
    `Video ${fmt(run.audioSeconds)} s, ${segs.length} shots. Export: ${proj?.exportUrl ? `${proj.exportUrl} (rendered ${proj.exportedAt?.toISOString() ?? '?'})` : 'none yet'}.`,
    busyJobs.length ? `In progress: ${busyJobs.map((j) => `${j.kind}${j.segmentId ? ` shot ${segs.findIndex((s) => s.id === j.segmentId) + 1}` : ''} (${j.status})`).join(', ')}.` : 'Nothing in progress.',
  ];
  for (const s of segs) {
    const used = await gensUsed(s.id);
    lines.push(
      [
        `\nSHOT ${s.index + 1}  ${fmt(s.startS)}–${fmt(s.endS)} s (${fmt(s.endS - s.startS)} s) · state ${s.state}${s.error ? ` · error: ${s.error}` : ''} · generations used ${used}${arena ? `/${arena.maxGens}` : ''}`,
        `  picture: ${s.frameSubject || s.framePrompt}`,
        s.endFrameUrl || s.endFramePrompt ? `  end picture: ${s.endFramePrompt ?? '(same as picture)'}${s.endFrameUrl ? '' : ' (no end frame drawn)'}` : '',
        `  motion: ${s.animationSubject || s.animationPrompt}`,
        s.must?.length ? `  must (the plan's contract — a shot that breaks one is not right): ${s.must.map((m, k) => `${k + 1}. [${m.kind}] ${m.text}`).join(' ')}` : '',
        `  camera fixed: ${s.cameraFixed ? 'yes' : 'no'} · clip edit: ${s.post ? JSON.stringify(s.post) : 'none'} · on-screen text: ${s.overlayText ?? 'none'}`,
        `  frame check: ${issuesText(s.frameQc)}`,
        s.frameQc?.suggestion?.picture ? `  frame check suggests picture: ${s.frameQc.suggestion.picture}` : '',
        s.videoUrl ? `  clip check: ${issuesText(s.qc)}` : '  no clip yet',
        s.qc?.suggestion?.motion ? `  clip check suggests motion: ${s.qc.suggestion.motion}` : '',
        s.qc?.measure ? `  measured: motion amount ×${fmt(s.qc.measure.amount)} of the reference, timing off ${fmt(s.qc.measure.timingS)} s, drift ${fmt(s.qc.measure.drift)}, jumps ${s.qc.measure.jumps.length}` : '',
        `  earlier takes: ${(s.frameHistory ?? []).length} frame versions, ${(s.videoHistory ?? []).length} clips`,
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  return lines.join('\n');
}

/** The skill's sheets for some shots, as pictures, plus the report's numbers. */
async function sheets(runId: string, shots: number[], which: string[]): Promise<ToolOutput> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qca-sheets-'));
  try {
    const { cmd, cwd } = sheetsCommand([runId, dir, ...(shots.length ? [`--shots=${shots.join(',')}`] : [])]);
    await exec(process.execPath, cmd, { cwd, maxBuffer: 32 * 1024 * 1024, timeout: 10 * 60 * 1000, windowsHide: true });
    const report = JSON.parse(await readFile(path.join(dir, 'report.json'), 'utf8')) as { shots: Record<string, unknown>[]; export: unknown };
    const files = await readdir(dir);
    const images: ToolImage[] = [];
    const captions: string[] = [];
    for (const n of shots) {
      for (const w of which) {
        const name = w === 'frames' ? `shot${n}-frames.jpg` : w === 'clip' ? `shot${n}-clip.jpg` : w === 'dense' ? `shot${n}-dense.jpg` : `shot${n}-ref-dense.jpg`;
        if (!files.includes(name)) continue;
        images.push(await picture(path.join(dir, name), w === 'dense' || w === 'ref_dense' ? 2000 : 1800));
        captions.push(
          w === 'frames'
            ? `shot ${n} frames: reference frame | our frame | (reference end | our end) | the product photos this shot was drawn from`
            : w === 'clip'
              ? `shot ${n} clip: top row the reference at 6 moments, bottom row our clip at the same moments`
              : w === 'dense'
                ? `shot ${n}: our clip at 10 frames a second (glitches last 1–3 frames)`
                : `shot ${n}: the reference at 10 frames a second`,
        );
      }
    }
    const numbers = report.shots
      .filter((s) => shots.includes(Number(s.shot)))
      .map((s) => `shot ${s.shot}: length ${s.seconds} s, clip ${s.clipSeconds ?? '–'} s; motion reference ${JSON.stringify(s.motionReference ?? null)}; motion ours ${JSON.stringify(s.motionOurs ?? null)}`)
      .join('\n');
    return { text: `Pictures, in order:\n${captions.map((c, k) => `${k + 1}. ${c}`).join('\n')}\n\nNumbers:\n${numbers}`, images };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const boxShape = z
  .object({ x0: z.number().min(0).max(1), y0: z.number().min(0).max(1), x1: z.number().min(0).max(1), y1: z.number().min(0).max(1) })
  .describe('A rectangle as fractions of the picture (0..1): left, top, right, bottom.');

/** A full-size crop of one picture (a frame, a photo, the reference or our clip at a moment). */
async function crop(file: string, box: { x0: number; y0: number; x1: number; y1: number }, atS: number | null, dir: string, k: number): Promise<string> {
  const out = path.join(dir, `c${k}.jpg`);
  const w = Math.max(0.02, box.x1 - box.x0);
  const h = Math.max(0.02, box.y1 - box.y0);
  const vf = `crop=iw*${w.toFixed(4)}:ih*${h.toFixed(4)}:iw*${box.x0.toFixed(4)}:ih*${box.y0.toFixed(4)},scale=600:-2:flags=lanczos`;
  await ffmpeg([...(atS != null ? ['-ss', atS.toFixed(3)] : []), '-i', file, '-vf', vf, '-frames:v', '1', '-q:v', '3', out]);
  return out;
}

async function waitIdle(runId: string): Promise<string> {
  const t0 = Date.now();
  const busyIds = async () => new Set((await db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.runId, runId), inArray(jobs.status, ['queued', 'running'])))).map((j) => j.id));
  const before = await busyIds();
  for (;;) {
    // Something finished: hand back, so the free shots can be looked at.
    if (Date.now() - t0 > POLL_MS && before.size) {
      const now = await busyIds();
      if ([...before].some((id) => !now.has(id))) return `A generation finished after ${Math.round((Date.now() - t0) / 1000)} s.\n\n${await status(runId)}`;
    }
    const { run, segs } = await load(runId);
    const busy = await db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.runId, runId), inArray(jobs.status, ['queued', 'running'])));
    const working = segs.some((s) => BUSY.includes(s.state)) || busy.length > 0 || ['approved', 'approved_plan', 'running', 'queued'].includes(run.status) || /working|_stage|generating/.test(run.status);
    if (!working) return `Idle after ${Math.round((Date.now() - t0) / 1000)} s.\n\n${await status(runId)}`;
    if (Date.now() - t0 > WAIT_MAX_MS) return `Still working after ${Math.round((Date.now() - t0) / 1000)} s (run status ${run.status}).

${await status(runId)}`;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/**
 * Judging apart from spending. Why: in the QC arena logs (docs/qc-arena/*\/agent.log,
 * 2026-11-14/15) the agent named real faults and then kept them as "fine":
 * a wrong logo colour "a viewer won't notice in 0.57 s", a mid-move dissolve that
 * "reads as a whip zoom", a turn the reference does not make "but ours is
 * consistent". The same leniency Anthropic reports of evaluators that grade
 * their own work (anthropic.com/engineering/harness-design-long-running-apps).
 */
export const QC_JUDGING = `Judging: judge first, then decide what to spend. For each shot name every fault you see against the reference and the photos; only then decide whether a fault is worth a generation. A fault you leave is still a fault: note it as one and give the shot the verdict kept_with_fault in finish — never call it fine, good or acceptable. These are faults however short or blurred the moment is: wrong, garbled or missing lettering, numbers, logos or patches; a detail in the wrong colour or on the wrong side; a missing or extra part (sleeves, collar, tags); a person unlike the talent portrait (sex, age); the reference's product, text or clothes coming back. A motion unlike the reference's (another order of moves, a missing or extra beat, a turn the reference does not make, a dissolve or morph mid-move) is a fault even when it looks good on its own: do not rename it as a style. To overrule a red automatic check, look first at the full-size crop or the dense sheet, then name in your note the check you overruled and what you saw.`;

export const QC_AGENT_SYSTEM = `You are the quality checker and fixer of one short product video, working alone: nobody will answer questions or look at it before you say it is finished. The video copies a reference video shot by shot with our product (from the product photos) in place of the reference's.

Your job: deliver the most faithful video you can — every shot looking and moving like the reference's shot, with OUR product exactly as in its photos — within the generation limit per shot. Then export it, check the export, and call finish.

How to work:
1. status — what the run is at, every shot's prompts, the app's automatic checks (frame check, clip check, measured motion) and the generations used.
2. Look for yourself: look_shots gives the sheets (reference vs ours). The automatic checks see small tiles and are sometimes wrong in both directions — treat them as hints, judge from the pictures. Use crop to compare lettering, numbers, logos and patches at full size between the product photos and our frame or clip; never judge text from the small sheets.
3. Frame stage (status awaiting_frame_review): for each shot compare our frame to the reference frame (framing and size of the product, crop, side shown, hands, set, light) and to the photos (every design detail: names, numbers, fonts, colours, patches and which side they are on, trims, logos, material). Redraw the frames that are wrong — with new words in the picture that state what must change; a redraw with the same words tends to repeat the defect. "Zoom out" fixes a product drawn too large. When every frame is right (or a frame is the best you can get), approve_frames: the clips are then made (a few minutes; call wait).
4. Clip stage (status ready): for each clip compare to the reference's clip: the camera move and the product's motion (direction, amount, timing), the ending, hands (none added, none lost, no deformed fingers), the product staying the product through the whole clip (lettering not morphing, patches not sliding, colours holding, fabric not melting), glitches of 1–3 frames, sudden jumps. Check the dense sheets for short glitches.
5. Fix in the cheapest way that works:
   - free: edit_clip — use another stretch of the vendor's longer clip (from_s/to_s, e.g. to cut a hand that appears at the start or a wander at the end), fade_out_s (never a zoom: a push-in added to a clip is a fault, not a fix); the stretch must be about the shot's own length (${RECUT_SPEED.min}–${RECUT_SPEED.max}×: never slowed or squeezed); restore_take — put back an earlier take that was better;
   - one generation: regenerate_clip (optionally with new motion words; video_model "fallback" — the owner's fallback model — when the run's model refuses or keeps failing the shot), redraw_frame (at the clip stage this also makes a new clip from the new frame).
   After a generation, wait, then look again: a new take can fix one thing and break another. Compare takes and keep the best.
6. Generations are limited per shot (status shows used/limit). Spend them where the defect is visible to a viewer (the product and talent faults under Judging always count as visible); do not burn them on what the viewer cannot see. When a shot is out of generations, keep its best take.
7. When every clip is as good as you can get it: export, look_export (the whole video at 10 frames a second and the measured export check), fix anything new (cuts, black or frozen frames, length), then finish with every shot's verdict.

${QC_JUDGING}

Rules: never stop to ask — decide. A tool that fails with a connection or database error is a passing outage: wait (call wait, or try again a minute later); never finish because tools failed. Do not change the timing of shots. Report findings tersely in your own notes as you go (one line per shot), then act.`;

/** Told to the agent when the app's auto-fix also works on the run (arena round 1). */
export const QC_AGENT_WITH_AUTOFIX = "The app's auto-fix with autopilot runs on this run too: after every generation it checks, regenerates what its checks mark red, approves the frames when they all pass, keeps a shot's best take when it runs out of tries, exports and checks the export by itself. You are the QC on top of it: review what it passes and fix what it missed. Do not fight it: while it has a fix queued or running for a shot, leave that shot alone until it is done; meanwhile review and fix the other shots. Its generations count toward the same per-shot limit, and it repeats the same words: where a defect keeps coming back, step in with new words before it spends the shot's generations. A shot you edit or restore is left alone by the auto-fix from then on. When it has exported, look at that export rather than exporting again unless a shot changed after it.";

/**
 * Told to the agent in the autopilot's review (lib/social/qcReview.ts): the auto-fix
 * has finished, the agent looks once and fixes, the app exports after it.
 */
export const QC_AGENT_REVIEW = (gens: number) => `THIS RUN: the app's auto-fix and autopilot have already made every clip, checked it and regenerated what their checks marked red; shots that ran out of tries kept their best take. You are the last look before the app exports and delivers it. Review every clip once against the reference (look_shots 'clip', and 'dense' where something may glitch), judge from the pictures — the automatic checks are hints and are sometimes wrong both ways (a measured "drift" during a zoom is often harmless). A finding marked "disputed" is a motion or camera fault the picture check reported where the measured motion follows the reference: the auto-fix left it for you — look at that shot ('dense') and fix it only when you see the fault yourself. Judge every shot first (the Judging rules above), then fix what a viewer would notice, cheapest first: edit_clip (another stretch of the vendor clip) and restore_take are free; you have ${gens} generation${gens === 1 ? '' : 's'} of your own per shot (regenerate_clip with new motion words, redraw_frame) — the tools refuse more. Where nothing is worth fixing, change nothing — but still name its faults. You do not export: when every shot is as good as you can get it, call finish with every shot's verdict, faults and changes; the app exports and checks the video after you. Be brief: a run that already looks right needs one look per shot and finish.`;

/**
 * Told to the agent in the autopilot's frame review (lib/social/qcReview.ts): the frames
 * passed the app's checks, the agent looks once and redraws, the app approves after it.
 */
export const QC_AGENT_FRAME_REVIEW = (gens: number) => `THIS RUN IS AT ITS FRAME REVIEW: the frames are drawn and passed the app's automatic frame checks; no clip is made yet. Nobody else looks at them: when you finish, the app approves them and every clip is made from these frames — a wrong frame makes every clip from it wrong, and a clip costs far more than a frame. Review every shot's frames once against the reference frame and the product photos (look_shots 'frames', crop for lettering, numbers, patches, trims): the product's shape and parts (sleeves, collar, hem), every design detail and which side it is on, the framing and size against the reference, the hands, what a start frame and its end frame must share (the same camera, framing, backdrop, light and product, differing only by the reference's own change — a pair that differs more makes the clip hard-cut to the end mid-shot). The automatic checks are hints, sometimes wrong both ways. Judge every shot first (the Judging rules above), then redraw what is really wrong or would make a bad clip, with new words in picture / end_picture that state what must change (the same words repeat the defect); zoom_out for a product drawn too large; restore_take where an earlier frame version was better (free). You have ${gens} redraw${gens === 1 ? '' : 's'} per shot — the tool refuses more. After a redraw, wait and look at it. You do not approve: when every frame is as good as you can get it, call finish with every shot's verdict, faults and changes. Be brief: frames that already look right need one look and finish.`;

/** Re-cuts (edit_clip) per shot in one review. */
const EDITS_PER_SHOT = 2;

export function qcAgentKit(runId: string, opts: { autoFix?: boolean; review?: { gens: number; stage?: 'frame' | 'clip' } } = {}): AgentKit & { finished: () => string | null; verdicts: () => ShotVerdict[] | null; gens: () => Record<string, number> } {
  let finishedNote: string | null = null;
  let verdicts: ShotVerdict[] | null = null;
  // The review's own generations, per shot number: limited to opts.review.gens.
  const spent: Record<string, number> = {};
  const spend = (shot: number) => {
    if (!opts.review) return;
    const n = spent[shot] ?? 0;
    if (n >= opts.review.gens) throw new Error(`No generations left for shot ${shot} in this review (${opts.review.gens} per shot): ${opts.review.stage === 'frame' ? 'use restore_take' : 'use edit_clip or restore_take'}, or keep it as it is.`);
    spent[shot] = n + 1;
  };
  // Re-cuts per shot in a review: each one is a look and a check more, and the shot 3 loop of
  // test 7 (2026-12-19) re-cut six times for half the review's turns.
  const edits: Record<string, number> = {};
  const editOnce = (shot: number) => {
    if (!opts.review) return;
    const n = edits[shot] ?? 0;
    if (n >= EDITS_PER_SHOT) throw new Error(`Refused: shot ${shot} was re-cut ${n} times in this review. Keep its best take (restore_take) or regenerate_clip with new motion words.`);
    edits[shot] = n + 1;
  };
  // The user stopped the auto-fix (Stop auto-fix): the autopilot's review makes and exports nothing more.
  const refuseWhenStopped = async () => {
    if (opts.review && (await autoFixStoppedByUser(runId))) throw new Error('The user stopped the auto-fix of this run: make nothing more. Call finish now.');
  };

  const tools: Record<string, KitTool> = {
    status: {
      description: "The run as it stands: its stage, every shot's prompts, the automatic frame/clip checks and measured motion, takes kept, generations used of the limit, and what is in progress. Call it first and after every wait.",
      shape: {},
      label: () => 'Reading the run…',
      run: () => status(runId),
    },

    look_shots: {
      description: "See shots against the reference: 'frames' = reference frame | our frame | (ends) | product photos; 'clip' = reference vs our clip at 6 moments; 'dense' = our clip at 10 fps; 'ref_dense' = the reference shot at 10 fps. Also returns the measured camera/motion numbers of reference and ours.",
      shape: {
        shots: z.array(z.number().int()).min(1).max(5).describe('Shot numbers, from 1. At most 5 at a time.'),
        which: z.array(z.enum(['frames', 'clip', 'dense', 'ref_dense'])).min(1).describe('Which sheets.'),
      },
      label: (i) => `Looking at shot ${((i.shots as number[]) ?? []).join(', ')}…`,
      run: async (input) => sheets(runId, (input.shots as number[]).map(Number), input.which as string[]),
    },

    crop: {
      description: 'Full-size crops to compare small details (lettering, numbers, fonts, logos, patches, fingers) side by side. Each item crops one picture: our start frame, our end frame, a product photo (by its number in the shot, from 1), the reference shot\'s frame, our clip at a second, or the reference video at a second of the shot.',
      shape: {
        shot: z.number().int().describe('Shot number, from 1.'),
        items: z
          .array(
            z.object({
              source: z.enum(['frame', 'end_frame', 'photo', 'reference_frame', 'clip', 'reference_clip']),
              box: boxShape,
              photo: z.number().int().optional().describe("For source 'photo': which of the shot's photos, from 1."),
              at_s: z.number().optional().describe("For 'clip' / 'reference_clip': seconds into the shot."),
            }),
          )
          .min(1)
          .max(6),
      },
      label: (i) => `Cropping details of shot ${i.shot}…`,
      run: async (input) => {
        const { segs } = await load(runId);
        const seg = shotOf(segs, input.shot);
        const [proj] = await db.select({ ref: socialProjects.referenceVideoUrl }).from(socialProjects).where(eq(socialProjects.runId, runId));
        // Where the shot starts in the reference: its own stretch (a clone that skipped shots is on
        // its own timeline), else the same second, as before those were stored.
        const refStartS = seg.refStartS ?? seg.startS;
        const dir = await mkdtemp(path.join(os.tmpdir(), 'qca-crop-'));
        try {
          const images: ToolImage[] = [];
          const notes: string[] = [];
          for (const [k, it] of (input.items as { source: string; box: { x0: number; y0: number; x1: number; y1: number }; photo?: number; at_s?: number }[]).entries()) {
            const url =
              it.source === 'frame' ? seg.frameUrl
              : it.source === 'end_frame' ? seg.endFrameUrl
              : it.source === 'photo' ? (seg.refUrls ?? [])[(it.photo ?? 1) - 1]
              : it.source === 'reference_frame' ? seg.sceneUrl
              : it.source === 'clip' ? seg.videoUrl
              : proj?.ref;
            const file = url ? localPath(url) : null;
            if (!file) {
              notes.push(`${k + 1}. ${it.source}: not available`);
              continue;
            }
            const atS = it.source === 'clip' ? Math.max(0, it.at_s ?? 0) : it.source === 'reference_clip' ? refStartS + Math.max(0, it.at_s ?? 0) : null;
            images.push(await picture(await crop(file, it.box, atS, dir, k), 600));
            notes.push(`${k + 1}. ${it.source}${it.photo ? ` ${it.photo}` : ''}${atS != null ? ` at ${it.at_s ?? 0} s` : ''}`);
          }
          return { text: `Crops, in order:\n${notes.join('\n')}`, images };
        } finally {
          await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      },
    },

    run_check: {
      description: "Run the app's automatic check again on one shot (frame check or clip check) and return its findings. Free of generations; use after a free fix (clip edit, restore) to get the measured numbers again.",
      shape: { shot: z.number().int(), stage: z.enum(['frame', 'clip']) },
      label: (i) => `Checking shot ${i.shot} again…`,
      run: async (input) => {
        const { segs } = await load(runId);
        const seg = shotOf(segs, input.shot);
        if (input.stage === 'frame') {
          const qc = await recheckFrames(seg.id);
          return `Frame check of shot ${seg.index + 1}: ${issuesText(qc)}${qc?.suggestion?.picture ? `\nSuggested picture: ${qc.suggestion.picture}` : ''}`;
        }
        await recheckClip(seg.id);
        const [fresh] = await db.select().from(segments).where(eq(segments.id, seg.id));
        return `Clip check of shot ${seg.index + 1}: ${issuesText(fresh?.qc)}${fresh?.qc?.measure ? `\nMeasured: amount ×${fmt(fresh.qc.measure.amount)}, timing ${fmt(fresh.qc.measure.timingS)} s, drift ${fmt(fresh.qc.measure.drift)}, jumps ${fresh.qc.measure.jumps.length}` : ''}`;
      },
    },

    redraw_frame: {
      description: 'Draw the shot\'s frame(s) again — one generation. Give new words in picture / end_picture to change what is drawn (they replace the current text), or zoom_out to step back from a product drawn too large. At the frame stage only the frame is drawn; at the clip stage a new clip is made from the new frame too.',
      shape: {
        shot: z.number().int(),
        picture: z.string().optional().describe('The new start-frame text, complete (replaces the current picture text).'),
        end_picture: z.string().optional().describe('The new end-frame text, complete (only for a shot with an end frame).'),
        zoom_out: z.enum(['start', 'end']).optional().describe('Only zoom out this drawn frame (frame stage).'),
      },
      label: (i) => `Redrawing shot ${i.shot}…`,
      run: async (input) => {
        const { run, segs } = await load(runId);
        const seg = shotOf(segs, input.shot);
        const frameStage = run.status === 'awaiting_frame_review';
        // Zoom out steps back from the reference's own scene (editorOps); a shot drawn from words
        // alone has none, and the job failed after taking a generation (test 7, 2026-12-19).
        if (input.zoom_out) {
          const source = input.zoom_out === 'end' ? seg.endFrameUrl : seg.frameUrl;
          if (!source || !seg.sceneUrl) throw new Error(`Refused: shot ${seg.index + 1} has no reference scene to zoom out from (drawn from words). Redraw it with new words in picture that say how far away the product is.`);
        }
        // The run's Flow credit limit (Settings › QC & auto-fix), before anything changes.
        await refuseOverFlowCap(seg, run, { frameOnly: frameStage || Boolean(input.zoom_out), mode: 'frame_and_video' });
        const patch: Partial<Seg> = {};
        if (typeof input.picture === 'string' && input.picture.trim()) patch.frameSubject = input.picture.trim();
        if (typeof input.end_picture === 'string' && input.end_picture.trim()) patch.endFramePrompt = input.end_picture.trim();
        if (Object.keys(patch).length) await db.update(segments).set(patch).where(eq(segments.id, seg.id));
        await refuseWhenStopped();
        spend(seg.index + 1);
        const res = await enqueueRegenerate({
          segmentId: seg.id,
          mode: 'frame_and_video',
          frameOnly: frameStage,
          ...(input.zoom_out ? { zoomOut: input.zoom_out as 'start' | 'end' } : {}),
          note: 'QC agent: redraw',
        });
        return `Queued (${res.credits} credits). Call wait, then look at it.`;
      },
    },

    regenerate_clip: {
      description: "Make the shot's clip again from its current frame(s) — one generation. Optionally new motion words (replace the current motion text), or the fallback video model ('fallback', set by the owner) when the run's model refuses or keeps failing the shot.",
      shape: {
        shot: z.number().int(),
        motion: z.string().optional().describe('The new motion text, complete.'),
        video_model: z.enum(['fallback']).optional().describe("'fallback' = the owner's fallback video model (Settings › QC & auto-fix); refused when none is set or it is the run's own model."),
        drop_end_frame: z.boolean().optional().describe('Make it from the start frame only (no end frame to land on). The first fix for a picture jump inside the shot when the shot has an end frame: the jump is almost always the video model cutting to it.'),
      },
      label: (i) => `Regenerating shot ${i.shot}…`,
      run: async (input) => {
        const { run, segs } = await load(runId);
        if (run.status !== 'ready') throw new Error(`The clips are made after the frames are approved (run is ${run.status}).`);
        const seg = shotOf(segs, input.shot);
        // The owner's fallback (it was a hard-coded "grok": test 6 sent two takes to a Grok key with no credits).
        let other: string | null = null;
        if (input.video_model) {
          other = fallbackFor(readAutoFixSettings(), run.videoProvider ?? getSetting('VIDEO_PROVIDER')) || null;
          if (!other) throw new Error('No fallback video model is set (Settings › QC & auto-fix). Regenerate with the run\'s model instead.');
          if (other === run.videoProvider) throw new Error(`The fallback video model is the run's own model (${other}). Regenerate without video_model.`);
        }
        await refuseOverFlowCap({ ...seg, needsEndFrame: seg.needsEndFrame && !input.drop_end_frame }, run, { videoProvider: other, mode: 'video_only' });
        const patch: Partial<Seg> = {};
        if (typeof input.motion === 'string' && input.motion.trim()) patch.animationSubject = input.motion.trim();
        // The end frame stays drawn for checking; only the video model stops getting it.
        if (input.drop_end_frame) Object.assign(patch, { endFrameToVideo: false });
        if (Object.keys(patch).length) await db.update(segments).set(patch).where(eq(segments.id, seg.id));
        await refuseWhenStopped();
        spend(seg.index + 1);
        const res = await enqueueRegenerate({ segmentId: seg.id, mode: 'video_only', note: 'QC agent: regenerate clip', ...(other ? { videoProvider: other } : {}) });
        return `Queued (${res.credits} credits). Call wait, then look at it.`;
      },
    },

    edit_clip: {
      description: `Free: cut the shot's clip again from the vendor's original clip (usually longer than the shot) and fit it to the shot. from_s/to_s = the stretch of the vendor clip used; it must be ${RECUT_SPEED.min}–${RECUT_SPEED.max}× the shot's length (it plays near real time: a shorter stretch would be slow motion, a longer one fast-forward — the tool refuses them; regenerate_clip instead). fade_out_s. Pass only what you change; clear removes the whole edit. ${EDITS_PER_SHOT} edits per shot in a review: a stretch that is not right after that will not be — keep the take or regenerate_clip.`,
      shape: {
        shot: z.number().int(),
        from_s: z.number().optional(),
        to_s: z.number().optional(),
        fade_out_s: z.number().optional(),
        clear: z.boolean().optional().describe('Remove every edit (the whole vendor clip, squeezed into the shot).'),
      },
      label: (i) => `Editing shot ${i.shot}'s clip…`,
      run: async (input) => {
        const { segs } = await load(runId);
        const seg = shotOf(segs, input.shot);
        editOnce(seg.index + 1);
        const post = input.clear
          ? null
          : {
              ...(seg.post ?? {}),
              ...(input.from_s != null ? { fromS: Number(input.from_s) } : {}),
              ...(input.to_s != null ? { toS: Number(input.to_s) } : {}),
              ...(input.fade_out_s != null ? { fadeOutS: Number(input.fade_out_s) } : {}),
            };
        // Never made-up frames (RECUT_SPEED), never a zoom to hide a fault (a picture jump inside the shot).
        if (post) {
          delete post.interpolate;
          delete post.pushIn;
        }
        // Near real time only: the stretch used, against the shot's length.
        const rawS = seg.generatedSeconds || seg.genLength;
        const shotS = seg.endS - seg.startS;
        const fromS = post?.fromS ?? 0;
        const toS = post?.toS ?? rawS;
        const speed = shotS > 0 ? (toS - fromS) / shotS : 1;
        if (!(speed >= RECUT_SPEED.min && speed <= RECUT_SPEED.max)) {
          const lo = +(shotS * RECUT_SPEED.min).toFixed(2);
          const hi = +(shotS * RECUT_SPEED.max).toFixed(2);
          throw new Error(
            `Refused: ${fromS}–${toS} s is ${(toS - fromS).toFixed(2)} s of vendor clip for a ${shotS.toFixed(2)} s shot (${speed.toFixed(2)}× — ${speed < 1 ? 'slow motion' : 'fast-forward'}). A re-cut must be ${lo}–${hi} s long. If no stretch that long is right, use regenerate_clip or keep the take.`,
          );
        }
        await editClip(seg.id, post, true);
        await keepShot(seg.id).catch(() => {});
        const raw = seg.generatedSeconds || seg.genLength;
        return `Done: shot ${seg.index + 1} is now cut ${JSON.stringify(post)} from the ${raw} s vendor clip. Its clip check was cleared — run_check it, and look at it.`;
      },
    },

    takes: {
      description: "A shot's earlier takes (newest first): frame versions and clips, each with what its check found. restore_take puts one back.",
      shape: { shot: z.number().int() },
      label: (i) => `Listing takes of shot ${i.shot}…`,
      run: async (input) => {
        const { segs } = await load(runId);
        const seg = shotOf(segs, input.shot);
        const frames = (seg.frameHistory ?? []).map((h, k) => `frame #${k}: ${issuesText(h.frameQc)}`);
        const clips = (seg.videoHistory ?? []).map((h, k) => `clip #${k}: ${issuesText(h.qc)}`);
        return [`Current frame: ${issuesText(seg.frameQc)}`, `Current clip: ${seg.videoUrl ? issuesText(seg.qc) : 'none'}`, ...frames, ...clips].join('\n') || 'No earlier takes.';
      },
    },

    restore_take: {
      description: 'Free: put an earlier frame version or clip back (number from takes). The current one joins the earlier takes.',
      shape: { shot: z.number().int(), kind: z.enum(['frame', 'clip']), take: z.number().int().min(0) },
      label: (i) => `Restoring a take of shot ${i.shot}…`,
      run: async (input) => {
        const { segs } = await load(runId);
        const seg = shotOf(segs, input.shot);
        if (input.kind === 'frame') await restoreFrames(seg.id, Number(input.take));
        else await restoreClip(seg.id, Number(input.take));
        // Not in the frame review: "keep" would also stop the auto-fix on this shot's clips.
        if (opts.review?.stage !== 'frame') await keepShot(seg.id).catch(() => {});
        return `Restored ${input.kind} #${input.take} of shot ${seg.index + 1}.`;
      },
    },

    wait: {
      description: 'Wait until something finishes (or nothing is being generated) — returns after at most 2 minutes with the status, so you can act on the shots that are free.',
      shape: {},
      label: () => 'Waiting for the generations…',
      run: () => waitIdle(runId),
    },

    approve_frames: {
      description: 'Approve the frames: the clips of every shot are made from them (a few minutes — then wait). Only at the frame stage.',
      shape: {},
      label: () => 'Approving the frames…',
      run: async () => {
        const { run, segs } = await load(runId);
        if (run.status !== 'awaiting_frame_review') throw new Error(`The run is ${run.status}, not at its frame review.`);
        if (segs.some((s) => BUSY.includes(s.state))) throw new Error('A frame is still being drawn: wait first.');
        await db.update(runs).set({ status: 'approved', updatedAt: new Date() }).where(and(eq(runs.id, runId), eq(runs.status, 'awaiting_frame_review')));
        return 'Approved: the clips are being made. Call wait.';
      },
    },

    export_video: {
      description: 'Render the finished video from the current clips (free, a minute or two), then look_export.',
      shape: {},
      label: () => 'Exporting…',
      run: async () => {
        const { run } = await load(runId);
        if (run.status !== 'ready') throw new Error(`The run is ${run.status}: export when the clips are made.`);
        await refuseWhenStopped();
        const { jobId } = await enqueueExport(runId);
        const t0 = Date.now();
        for (;;) {
          const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
          if (job?.status === 'done') return 'Exported. Call look_export.';
          if (!job || job.status === 'failed' || job.status === 'cancelled') throw new Error(`The export failed: ${job?.error ?? 'job gone'}`);
          if (Date.now() - t0 > 10 * 60 * 1000) return 'Still rendering after 10 minutes: call wait, then look_export.';
          await new Promise((r) => setTimeout(r, POLL_MS));
        }
      },
    },

    look_export: {
      description: "The exported video: at 10 frames a second, plus the measured export check (length, jumps outside cuts, black, frozen frames, sound vs the reference).",
      shape: {},
      label: () => 'Checking the export…',
      run: async () => {
        const { run, segs } = await load(runId);
        const [proj] = await db.select().from(projects).where(eq(projects.runId, runId));
        const file = proj?.exportUrl ? localPath(proj.exportUrl) : null;
        if (!proj?.exportUrl || !file) throw new Error('No export yet: export_video first.');
        const stale = segs.some((s) => proj.exportedAt && s.updatedAt > proj.exportedAt);
        const speed = run.speed && run.speed > 0 ? run.speed : 1;
        // Each shot against its own stretch of the reference (a clone that skipped shots is on its own timeline).
        const res = await checkExport({ exportUrl: proj.exportUrl, ...(await exportReference(runId, segs, speed)) });
        const dir = await mkdtemp(path.join(os.tmpdir(), 'qca-exp-'));
        try {
          const out = path.join(dir, 'e.jpg');
          await ffmpeg(['-i', file, '-vf', 'fps=4,scale=150:-2,tile=10x6', '-frames:v', '1', '-q:v', '4', out]);
          return {
            text: `${stale ? 'WARNING: a shot changed after this export — export again.\n' : ''}Export check: ${res.verdict}${res.issues.length ? ': ' + res.issues.map((i) => `[${i.severity} ${i.kind}${i.shot ? ` shot ${i.shot}` : ''}] ${i.note}`).join(' | ') : ', no findings'}.\nPicture: the export at 4 frames a second, left to right, top to bottom.`,
            images: [await picture(out, 1500)],
          };
        } finally {
          await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      },
    },

    finish: {
      description:
        "Say the video is finished or that you stop, with every shot's verdict. right = you looked and found no fault; kept_with_fault = a fault you name is still there (not worth a generation, out of generations, or the best take has it); failed = the shot is not usable; not_checked = you could not look at it. A fault you saw is never 'right'.",
      shape: {
        shots: z
          .array(
            z.object({
              shot: z.number().int().describe('Shot number, from 1.'),
              verdict: z.enum(['right', 'kept_with_fault', 'failed', 'not_checked']),
              faults: z.string().describe("Every fault still there, tersely; '' only when the verdict is right."),
              changed: z.string().describe("What you changed in this shot ('' when nothing)."),
            }),
          )
          .describe('One entry per shot of the run.'),
        note: z.string().optional().describe('Anything beyond the shots, e.g. a provider outage or why you stopped.'),
      },
      label: () => 'Finishing…',
      run: async (input) => {
        const list = (Array.isArray(input.shots) ? input.shots : []) as ShotVerdict[];
        const { segs } = await load(runId);
        const missing = segs.map((_, k) => k + 1).filter((n) => !list.some((v) => Number(v.shot) === n));
        if (missing.length) throw new Error(`Give a verdict for every shot: missing shot ${missing.join(', ')}.`);
        const wrong = list.filter((v) => v.verdict === 'right' && v.faults.trim());
        if (wrong.length) throw new Error(`Shot ${wrong.map((v) => v.shot).join(', ')}: a shot with a fault still there is kept_with_fault (or failed), not right. Change the verdict, or empty faults if the fault is gone.`);
        const bare = list.filter((v) => v.verdict !== 'right' && !v.faults.trim());
        if (bare.length) throw new Error(`Shot ${bare.map((v) => v.shot).join(', ')}: name the fault (or why it was not checked).`);
        verdicts = [...list].sort((a, b) => a.shot - b.shot);
        finishedNote = [
          ...verdicts.map((v) => `S${v.shot} ${v.verdict.replace(/_/g, ' ')}${v.faults.trim() ? `: ${v.faults.trim()}` : ''}${v.changed.trim() ? ` (changed: ${v.changed.trim()})` : ''}`),
          ...(input.note ? [String(input.note)] : []),
        ]
          .join('\n')
          .slice(0, 2000);
        const arena = await arenaOf(runId);
        if (arena) await markArena(runId, { ...arena, finishedAt: new Date().toISOString(), finishNote: finishedNote });
        return 'Recorded. Stop here.';
      },
    },
  };

  const frameReview = opts.review?.stage === 'frame';
  if (opts.review) {
    // The app approves, exports and checks: the review only looks and fixes.
    delete tools.approve_frames;
    delete tools.export_video;
    delete tools.look_export;
  }
  if (frameReview) {
    // No clips yet.
    delete tools.regenerate_clip;
    delete tools.edit_clip;
  }
  return {
    server: 'qcagent',
    noun: 'The QC agent',
    system: opts.review ? `${QC_AGENT_SYSTEM}\n\n${frameReview ? QC_AGENT_FRAME_REVIEW(opts.review.gens) : QC_AGENT_REVIEW(opts.review.gens)}` : opts.autoFix ? `${QC_AGENT_SYSTEM}\n\n${QC_AGENT_WITH_AUTOFIX}` : QC_AGENT_SYSTEM,
    tools,
    maxIterations: frameReview ? 100 : opts.review ? 150 : 400,
    finished: () => finishedNote,
    verdicts: () => verdicts,
    gens: () => ({ ...spent }),
  };
}
