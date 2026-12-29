import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { characters, references, runs, segments, socialProjects, socialTemplates } from '../db/schema';
import { getStyle } from '../domain/styles';
import { probeDuration, run as ffmpeg } from '../render/ffmpeg';
import { localPath } from '../storage';
import { namesFrom } from '../providers/promptSafety';
import { imageBlock, isMock, photoQuarters, qcModel, quartersAddDetail, structured } from './analyze';
import { referenceFrame } from './build';
import { disputeIssues, localChanges, measureClip, measureIssues, type AppTransition } from './clipMeasure';
import type { ClipPost } from './templateTypes';
import { endFrameAgain, FRAME_QC_KINDS, QC_KINDS, type Box, type ClipQc, type FrameQc, type FrameQcIssue, type MustKind, type PromptSuggestion, type QcIssue, type QcKind, type QcMark, type ShotMust } from './clipQcTypes';
import { clipFaceIssues, faceCheckOn, frameFaceIssues } from './faceMeasure';
import { clipGradeIssues, gradeCheckOn } from './gradeMeasure';
import { missesText, placeOf, regionMisses } from './qcMisses';
import { arenaOf } from './arena';
import { setFramesFor } from './setFrames';
import { edgeDifference } from './sameImage';
import { forkCacheOn } from '../claudeCode/forkCache';
import { PARTS_TO_CHECK } from './productParts';
import { settledStart } from './video';
import { CAMERA_LINE_RULE } from './motionText';

/**
 * The automatic checks of a Social shot — the in-app half of the social-qc
 * skill (.claude/skills/social-qc), run by the worker as soon as a frame or a
 * clip is made.
 *
 *   checkFrames  the drawn start/end frame against the reference frame it
 *                copies and the product photos
 *   checkClip    12 moments of the clip against the approved start frame, the
 *                photos and the reference shot
 *
 * They only report. What happens next is the owner's choice (Settings › QC &
 * auto-fix): off (the default), the user reads the findings on the run page or
 * in the editor and decides (Redraw, Zoom out, Regenerate clip); on, the
 * worker regenerates what is red until it passes, within the limits set there
 * (lib/queue/autoFix.ts), and also runs the whole-run rounds
 * (lib/queue/qcRounds.ts).
 */

const ENABLED = (process.env.CLIP_QC ?? 'on') !== 'off';

const MOMENTS = 12;

const QcModel = z.object({
  issues: z.array(
    z.object({
      kind: z.enum(QC_KINDS),
      severity: z.enum(['severe', 'minor']),
      note: z.string().describe('What is wrong and where, in a few words ("a second hand enters from the right at moment 7").'),
      moment: z.number().int().nullable().describe('The moment (1–12) where it shows, or null.'),
      atS: z.number().nullable().describe('Seconds into the clip, for a finding seen in the MARK CLOSE-UPS or SUDDEN CHANGES sheets (their labels give the times); null otherwise.'),
    }),
  ),
  suggestion: z
    .object({
      motion: z.string().describe(`The whole new text of the MOTION field. ${CAMERA_LINE_RULE}`),
      why: z.string().describe('Which words caused the defect and what changed, in one sentence.'),
    })
    .nullable()
    .describe('Only when a defect comes from the wording of MOTION; null otherwise.'),
});

/**
 * The shot's contract (segments.must, written with the plan): graded item by item, an
 * unmet item becomes an issue here in code — product and talent severe, motion severe
 * when the main action goes another way (main_path_wrong), else minor, ending minor — so the verdict holds the line the plan set (lib/social/clipQcTypes.ts ShotMust).
 */
const MUST_RULES = `THIS SHOT MUST, when given: what this shot was planned to show, agreed
before it was made. Grade every item in must: met, unmet, not_shown (the
side or moment it names is not in what you were given), or item_wrong (the
item itself contradicts the product photos, the product facts or the
reference — the plan got it wrong), and say where you looked. An unmet item counts however brief or small it is; an item met only
at the end (a name that reads other letters first) is unmet. List an unmet
item in must only, not again in issues.`;

const MustResultModel = z
  .array(
    z.object({
      item: z.number().int().describe('The item number in THIS SHOT MUST.'),
      status: z.enum(['met', 'unmet', 'not_shown', 'item_wrong']),
      frame: z.enum(['start', 'end']).nullable().describe('Frame check: the frame graded. Clip check: null.'),
      where: z.string().describe('Where you looked or saw it broken: the moment, close-up row or frame, and what it shows.'),
      main_path_wrong: z
        .boolean()
        .nullable()
        .describe('Clip check, an unmet motion item only: true when the main action breaks MAIN ACTION (another start, path, direction or action than the reference); false for a small difference. Null otherwise.'),
    }),
  )
  .describe('One entry per THIS SHOT MUST item; empty when none is given.');

/** The shot's contract from its segment, optionally only some kinds; [] when none. */
export async function mustFor(shot: { runId: string; index: number } | null | undefined, kinds?: readonly MustKind[]): Promise<ShotMust[]> {
  if (!shot) return [];
  const [s] = await db.select({ must: segments.must }).from(segments).where(and(eq(segments.runId, shot.runId), eq(segments.index, shot.index)));
  return (s?.must ?? []).filter((m) => m?.text?.trim() && (!kinds || kinds.includes(m.kind)));
}

function mustText(items: ShotMust[]): string {
  return `THIS SHOT MUST (agreed when it was planned — grade every item):\n${items.map((m, k) => `${k + 1}. [${m.kind}] ${m.text.trim()}`).join('\n')}`;
}

/** Unmet contract items, with what each is: severe for product, talent and a main action that goes another way. */
function unmetMust(items: ShotMust[], results: z.infer<typeof MustResultModel> | undefined): { must: ShotMust; severity: 'severe' | 'minor'; frame: 'start' | 'end' | null; note: string; wrong?: boolean }[] {
  return (results ?? []).flatMap((r) => {
    const must = items[r.item - 1];
    // A wrong item is the plan's mistake, not the clip's: shown, never remade for.
    if (must && r.status === 'item_wrong') return [{ must, severity: 'minor' as const, frame: r.frame, note: `The plan's must looks wrong: ${must.text.trim()} — ${r.where.trim()}`, wrong: true }];
    if (!must || r.status !== 'unmet') return [];
    const severity = must.kind === 'product' || must.kind === 'talent' || (must.kind === 'motion' && r.main_path_wrong) ? ('severe' as const) : ('minor' as const);
    return [{ must, severity, frame: r.frame, note: `Must: ${must.text.trim()} — ${r.where.trim()}` }];
  });
}

// Asked for only when the shot has a contract: shots without one keep the schema they had.
const QcMustModel = QcModel.extend({ must: MustResultModel });

const MUST_CLIP_KIND: Record<MustKind, QcKind> = { product: 'product_changed', talent: 'face_changed', motion: 'motion_mismatch', ending: 'ending_wrong' };

const QC_SYSTEM = `
You check one AI-generated video clip of a product ad before it is used. The
clip copies one shot of a reference video with our product. You get:
  - START FRAME: the approved first frame of our clip. The product must stay
    exactly as it is here for the whole clip.
  - PRODUCT PHOTOS: the real product.
  - REFERENCE: the shot being copied, 12 moments left to right, top row then
    bottom row (may be missing).
  - OUR CLIP: the same 12 moments of our clip.
  - What the clip was asked to do.

List every defect. Severe = the clip cannot be used as is:
  extra_hands      a hand, finger or arm that is not in the reference shot at
                   that point, or more hands than the reference
  hand_deformed    a hand with wrong fingers, melting, bending impossibly
  product_changed  the product stops matching the start frame: lettering or
                   numbers garbled, changing or vanishing, a patch moving,
                   redrawing or changing design, colours shifting, the garment
                   turning into another garment
  fabric_glitch    fabric tearing, melting, merging with the hanger or hands
  object_appeared  an object, person or text that pops in or out, or a prop that
                   becomes another one (see PROPS)
  added_text       captions, logos or text not in the start frame, or the
                   reference product's team logo appearing anywhere in the set
  motion_mismatch  the main action goes another way than the reference's (see
                   MAIN ACTION); a small difference in it is minor
Minor = worth a look, usable:
  camera_mismatch  the camera moves clearly unlike the reference (direction,
                   amount); our clip is played faster than real time, so judge
                   the path, not the speed
  ending_wrong     the end unlike the reference (fade vs cut, where it lands)
  other            anything else odd
A severe kind can be minor when it is small and brief (a fingertip at the edge
for one moment).

Severe means a viewer would notice it at normal size on a phone: a name or
number that reads differently or turns to gibberish, a patch that vanishes or
becomes a different design, the garment changing colour or type, a clear extra
hand. The fine artwork inside a small patch shimmering or simplifying a little
between moments is normal for every video model and NOT a defect (the user has
accepted such clips); at most minor when a part of the design clearly
disappears. The tiles are small: do not read compression or tile-size loss of
detail as change.

MAIN ACTION. The one thing the shot is about (a roller going up over the
number, a hand turning the sleeve). Follow it through REFERENCE and OUR CLIP
moment by moment: where on the product it starts, which way it goes, what it
passes over, where it ends. Severe motion_mismatch when a viewer who sees the
two side by side would say it is another action: it starts on another part of
the product (the other side of the chest), goes another way, first goes the
opposite way for a good part of the shot, passes over areas the reference
never touches, or does another thing. Minor or nothing when the path is the
same and only the reach, speed, timing or the hand's pose differ a little.
Where the reference is missing, or our product differs so the reference's
place does not exist on it, judge the path MOTION asks for.

${PARTS_TO_CHECK}

PROPS. A tool or prop in use (a lint roller, a steamer, a hanger, a box) must
stay the one in the START FRAME: its handle, shape, material and colour. When
in OUR CLIP it is plainly another design (a short wooden handle becomes a
long metal wire frame), that is object_appeared, severe. A part hidden by the
hand, turned away, blurred or out of the frame is not a change, and neither is
a prop that only differs from the reference's.

Camera: the clip has been edited — sped up to fit the shot and sometimes with
a slow push-in added — so a steady zoom across moments is a push, not a jump.
Call a jump only when two consecutive moments are clearly a different
composition (a cut). A camera move unlike the reference is minor — but not
when it goes too far and cuts what the shot is there to show: a name, number,
patch or logo that the REFERENCE keeps whole in the picture at that moment and
OUR CLIP cuts at the edge or loses is camera_mismatch, severe. Compare the
same mark at the same moment; a mark the reference cuts too is no fault.

Not defects: the small "Veo" watermark in a corner; hands that the reference
also has at that moment; motion blur and compression softness; the product
being our product rather than the reference's (that is the point); lighting
that follows the reference.

PRODUCT FACTS and TEMPLATE NOTES, when given, come from the user and from
earlier clones of this template: check the note's known mistakes first (a
fade that lights the name up, a hand that covers the patch), and take the
facts over what the photos seem to show.

USER-REPORTED, when given: problems the user saw on this shot that an earlier
check missed. Look for each one first, in every sheet; report it when the clip
still has it.

MARK CLOSE-UPS, when given: for each name, number, logo or patch of the
product, one sheet of six crops at full resolution — top-left is that area of
the START FRAME, then the same area of OUR CLIP at the times in its label. The
crop stays fixed while the product moves, so the mark sliding out of the crop
is not a change. Compare each crop with the start-frame crop: spelling, digits,
font, outline, patch design. Lettering that reads differently, garbles or
loses a part is product_changed — these crops show what the small tiles
cannot, so judge lettering from them.

TURNS AND THE END FRAME. When the product turns, the side that comes into view
is not in the START FRAME: compare it with the END FRAME (when given) and the
PRODUCT PHOTOS. From the first moment that side is readable, every name and
number on it must read as in the END FRAME and the photos, at every moment
after — a side that reads other letters for part of the clip (a placeholder
"PLAYER 00", a made-up name or number) and only the right ones at the end is
product_changed, severe, even though the clip ends right. Read the lettering
of that side in every moment where it shows, not only in the last.

LAST MOMENTS, when given: the clip's final frames, six across. The clip must
arrive at its last frame through the motion it was doing. A switch or
crossfade in these frames — lettering, side, pose or framing changing within a
frame or two, ghosted double letters, one picture fading into another — is
frame_jump, severe, with the time of the frame where it shows.

SUDDEN CHANGES, when given: a detector marked up to three moments where one
area of OUR CLIP changes far more than the rest of the picture for a frame or
two — the kind of glitch that falls between the 12 moments. Each row is the
frame before, at and after, cropped around that area. Most are harmless (a
hand moving fast, a blink, a fold settling, a light flicker the reference also
has). Report only a defect you can see in the row — something popping in or
out, lettering morphing, a finger or hand appearing, a flash — with its time.
Each row also says what the numbers show on the frame after: FLASH — the
area changed for one frame and went back (a one-frame glitch); STEP — it
changed and stayed changed (something appeared, vanished or swapped places);
moving — it kept changing (fast motion, usually harmless). The label points,
the row decides: report what you see in it.

EVIDENCE. Before you list a defect, name where it shows — the moment number,
or the close-up or sudden-change row and its time — and look once for what
speaks against it: the reference doing the same at that moment, motion blur,
a tile too small to read, the product's own design in the photos, the clip
being sped up. List it when it still stands at the place you named. This is
not a reason to soften what you can point to: lettering that reads
differently in a close-up stays severe. Motion, timing and camera are also
measured from every frame, separately; report them only from what the tiles
plainly show (another direction, another path, a still clip where the
reference moves), never from speed.

Return an empty list when the clip is clean. Do not invent problems; when
unsure whether something is a defect, leave it out.

${MUST_RULES}

SUGGESTION. When a defect comes from the wording of MOTION (it asks for the
hand to rest where it covers the patch, it never says the camera holds still,
it asks for a move the reference does not make, it invites an extra hand),
rewrite MOTION so a new clip would get it right, and say why. Keep everything
that is right word for word; change only what causes the defect. A defect the
video model made despite clear words (it added a hand it was told not to) gets
no suggestion: return null — a new take is the fix.
`.trim();

/** `count` moments of a stretch of video, tiled 6 across, as one JPEG. */
async function strip(file: string, fromS: number, seconds: number, dir: string, name: string): Promise<Buffer> {
  const out = path.join(dir, `${name}.jpg`);
  const rows = Math.ceil(MOMENTS / 6);
  await ffmpeg([
    '-ss', fromS.toFixed(3), '-t', seconds.toFixed(3), '-i', file,
    '-vf', `fps=${(MOMENTS / seconds).toFixed(4)},scale=256:-2,tile=6x${rows}:padding=3:color=white`,
    '-frames:v', '1', '-q:v', '4', out,
  ]);
  return readFile(out);
}

/** Seconds before a clip's end that LAST MOMENTS shows. */
const LAST_MOMENTS_AT = [0.65, 0.45, 0.3, 0.18, 0.09, 0.03];

/**
 * The clip's last frames, 6 across: where a video model switches or crossfades into the end
 * frame (a Rays turn read "PLAYER 00" for the whole clip and "DÍAZ 2" only on its last frame,
 * 2026-12-07) — after the 12 moments, which stop short of the end.
 */
async function lastMoments(file: string, length: number, dir: string): Promise<{ data: Buffer; times: number[] } | null> {
  const times = LAST_MOMENTS_AT.map((d) => Math.max(0, length - d));
  if (length < 1) return null;
  const files: string[] = [];
  for (const [k, t] of times.entries()) {
    const f = path.join(dir, `last${k}.jpg`);
    await ffmpeg(['-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=256:-2', '-q:v', '4', '-y', f]);
    files.push(f);
  }
  const out = path.join(dir, 'last.jpg');
  await ffmpeg([...files.flatMap((f) => ['-i', f]), '-filter_complex', `${files.map((_, k) => `[${k}:v]`).join('')}hstack=inputs=${files.length}`, '-frames:v', '1', '-q:v', '4', '-y', out]);
  return { data: await readFile(out), times };
}

const jpeg = (data: Buffer): Anthropic.ImageBlockParam => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/jpeg', data: data.toString('base64') },
});

/**
 * The same 12 moments of the reference shot and of our clip, as two labelled
 * pictures (for the auto-fix's motion rewrite). Empty when a file is missing.
 */
export async function clipStrips(args: { clipUrl: string; referenceUrl: string | null; startS: number; seconds: number }): Promise<Anthropic.Beta.BetaContentBlockParam[]> {
  const file = localPath(args.clipUrl);
  if (!file || !(args.seconds > 0)) return [];
  const dir = await mkdtemp(path.join(os.tmpdir(), 'clip-strips-'));
  try {
    const length = await probeDuration(file).catch(() => 0);
    const seconds = length > 0 ? Math.min(args.seconds, length) : args.seconds;
    const out: Anthropic.Beta.BetaContentBlockParam[] = [];
    const ref = args.referenceUrl ? localPath(args.referenceUrl) : null;
    const theirs = ref ? await strip(ref, args.startS, args.seconds, dir, 'ref').catch(() => null) : null;
    if (theirs) out.push({ type: 'text', text: 'THE REFERENCE SHOT (12 moments, left to right, top to bottom):' }, jpeg(theirs));
    const ours = await strip(file, 0, seconds, dir, 'ours').catch(() => null);
    if (ours) out.push({ type: 'text', text: 'OUR CLIP WITH THE MISTAKE (the same 12 moments):' }, jpeg(ours));
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Boxes the frame check gave, kept only when they make sense (at most 4). */
function cleanMarks(raw: { label: string; box: Box }[] | null | undefined): QcMark[] {
  return (raw ?? [])
    .filter((m) => {
      const b = m?.box;
      return b && [b.x0, b.y0, b.x1, b.y1].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) && b.x1 - b.x0 > 0.01 && b.y1 - b.y0 > 0.01;
    })
    .slice(0, 4)
    .map((m) => ({ label: String(m.label).slice(0, 60), box: m.box }));
}

/** A box grown by `grow` of its size on every side and to at least `min` of the frame, kept inside it. */
function around(b: Box, grow: number, min: number): Box {
  const cx = (b.x0 + b.x1) / 2;
  const cy = (b.y0 + b.y1) / 2;
  const w = Math.min(1, Math.max(min, (b.x1 - b.x0) * (1 + 2 * grow)));
  const h = Math.min(1, Math.max(min, (b.y1 - b.y0) * (1 + 2 * grow)));
  const x0 = Math.min(Math.max(0, cx - w / 2), 1 - w);
  const y0 = Math.min(Math.max(0, cy - h / 2), 1 - h);
  return { x0, y0, x1: x0 + w, y1: y0 + h };
}

const cropOf = (b: Box) =>
  `crop=w=iw*${(b.x1 - b.x0).toFixed(4)}:h=ih*${(b.y1 - b.y0).toFixed(4)}:x=iw*${b.x0.toFixed(4)}:y=ih*${b.y0.toFixed(4)}`;
/** One tile: the crop, fitted into TILE×TILE on white, so tiles of any shape line up. */
const TILE = 400;
const tileOf = (b: Box) =>
  `${cropOf(b)},scale=${TILE}:${TILE}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${TILE}:${TILE}:(ow-iw)/2:(oh-ih)/2:white,setsar=1`;

/** A boxed area of a still, a little larger than the box, at full resolution (the user's marked area). */
export async function regionCrop(url: string, box: Box): Promise<Anthropic.ImageBlockParam | null> {
  const file = localPath(url);
  if (!file) return null;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qc-region-'));
  try {
    const out = path.join(dir, 'region.jpg');
    await ffmpeg(['-i', file, '-vf', `${cropOf(around(box, 0.15, 0.12))},scale='min(1024,iw*3)':-2:flags=lanczos`, '-frames:v', '1', '-q:v', '3', out]);
    return jpeg(await readFile(out));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** When in the clip the mark sheets look (fractions of its length). */
const MARK_AT = [0.1, 0.3, 0.5, 0.7, 0.9];

/**
 * A mark's sheet: the start frame's crop, then the same area of the clip at
 * MARK_AT, at full resolution, 3 × 2 tiles. Lettering that morphs between the
 * 12 small moments shows here (the small tiles hide a plain vs ornate "34").
 */
async function markSheet(clip: string, frame: string, box: Box, seconds: number, dir: string, name: string): Promise<Buffer> {
  const b = around(box, 0.25, 0.12);
  const out = path.join(dir, `${name}.jpg`);
  const inputs = MARK_AT.flatMap((f) => ['-ss', (seconds * f).toFixed(3), '-i', clip]);
  const tiles = [`[0:v]${tileOf(b)}[t0]`, ...MARK_AT.map((_, k) => `[${k + 1}:v]${tileOf(b)}[t${k + 1}]`)];
  await ffmpeg([
    '-i', frame, ...inputs,
    '-filter_complex', `${tiles.join(';')};[t0][t1][t2]hstack=3[top];[t3][t4][t5]hstack=3[bot];[top][bot]vstack=2`,
    '-frames:v', '1', '-q:v', '3', out,
  ]);
  return readFile(out);
}

/**
 * The sudden-changes sheet: for each moment the detector marked, the frame
 * before, at and after, cropped around the area that changed. One row each.
 */
async function changesSheet(clip: string, changes: { atS: number; box: Box }[], dir: string): Promise<Buffer> {
  const out = path.join(dir, 'changes.jpg');
  const step = 1 / 24;
  const inputs: string[] = [];
  const tiles: string[] = [];
  const rows: string[] = [];
  changes.forEach((c, r) => {
    const b = around(c.box, 0.5, 0.25);
    const names: string[] = [];
    [-step, 0, step].forEach((d, k) => {
      const i = r * 3 + k;
      inputs.push('-ss', Math.max(0, c.atS + d).toFixed(3), '-i', clip);
      tiles.push(`[${i}:v]${tileOf(b)}[c${i}]`);
      names.push(`[c${i}]`);
    });
    rows.push(`${names.join('')}hstack=3[r${r}]`);
  });
  const stack = changes.length > 1 ? `;${changes.map((_, r) => `[r${r}]`).join('')}vstack=${changes.length}` : '';
  await ffmpeg([...inputs, '-filter_complex', `${tiles.join(';')};${rows.join(';')}${stack}`, '-frames:v', '1', '-q:v', '3', out]);
  return readFile(out);
}

/**
 * The close looks a clip check adds to its 12 small moments: each lettering
 * mark the frame check found, at full size through the clip, and the moments
 * where one area changes suddenly (lib/social/clipMeasure.ts localChanges).
 * Never throws: a sheet that cannot be made is left out.
 */
async function closeUpBlocks(
  clip: string,
  frameUrl: string,
  seconds: number,
  shot: { runId: string; index: number } | null,
  dir: string,
  given?: QcMark[] | null,
): Promise<Anthropic.Beta.BetaContentBlockParam[]> {
  const out: Anthropic.Beta.BetaContentBlockParam[] = [];
  const frame = localPath(frameUrl);
  if (frame && (given || shot)) {
    const marks = given
      ? given
      : ((
          await db
            .select({ frameQc: segments.frameQc })
            .from(segments)
            .where(and(eq(segments.runId, shot!.runId), eq(segments.index, shot!.index)))
            .catch(() => [])
        )[0]?.frameQc?.marks ?? []);
    for (const [k, m] of marks.slice(0, 3).entries()) {
      const sheet = await markSheet(clip, frame, m.box, seconds, dir, `mark${k}`).catch(() => null);
      if (!sheet) continue;
      const times = MARK_AT.map((f) => (seconds * f).toFixed(1) + 's').join(', ');
      out.push({ type: 'text', text: `MARK CLOSE-UP ${k + 1} — ${m.label} (top-left: start frame; then our clip at ${times}):` }, jpeg(sheet));
    }
  }
  const changes = await localChanges(clip, seconds).catch(() => [] as Awaited<ReturnType<typeof localChanges>>);
  if (changes.length) {
    const sheet = await changesSheet(clip, changes, dir).catch(() => null);
    if (sheet) {
      const what = { flash: 'FLASH', step: 'STEP', change: 'moving' } as const;
      const rows = changes.map((c, r) => `row ${r + 1}: around ${c.atS.toFixed(2)}s, ${what[c.kind]}`).join('; ');
      out.push({ type: 'text', text: `SUDDEN CHANGES (each row: the frame before, at and after; ${rows}):` }, jpeg(sheet));
    }
  }
  return out;
}

/**
 * What the checks are told beyond the pictures, for one shot of a run:
 * the template's notes (the whole template and this shot — what it must be,
 * the mistakes it invites) and the product facts the user confirmed on the
 * clone. Null parts when there are none (not a template run, nothing noted).
 */
export async function qcNotesFor(
  shot?: { runId: string; index: number } | null,
  stage: 'frame' | 'clip' = 'clip',
): Promise<{ template: string | null; product: string | null; missed?: string | null }> {
  if (!shot) return { template: null, product: null };
  // A QC arena run is isolated: nothing learned on earlier runs is told to its checks.
  const arena = await arenaOf(shot.runId).catch(() => null);
  const missed = arena ? null : await missesText(shot.runId, shot.index, stage).catch(() => null);
  const [p] = await db
    .select({ facts: socialProjects.productFacts, templateId: socialProjects.templateId })
    .from(socialProjects)
    .where(eq(socialProjects.runId, shot.runId));
  if (!p) return { template: null, product: null, missed };
  let template: string | null = null;
  if (p.templateId && !arena) {
    const [t] = await db.select({ notes: socialTemplates.qcNotes, shots: socialTemplates.shots }).from(socialTemplates).where(eq(socialTemplates.id, p.templateId));
    const own = t ? [...t.shots].sort((a, b) => a.index - b.index)[shot.index]?.qcNotes : null;
    template = [t?.notes?.trim(), own?.trim() ? 'This shot: ' + own.trim() : null].filter(Boolean).join('\n') || null;
  }
  return { template, product: p.facts?.trim() || null, missed };
}

/** The notes as text for a check's request, or nothing. */
export function notesText(notes: { template: string | null; product: string | null; missed?: string | null }): string {
  return [
    notes.missed ?? null,
    notes.product ? 'PRODUCT FACTS (confirmed by the user — true even where the photos are too small to show it):\n' + notes.product : null,
    notes.template ? 'TEMPLATE NOTES (what this shot must be, learned from earlier clones):\n' + notes.template : null,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * A run's reference video, and whether the run's timeline is the reference's
 * (same length: every shot kept, in order, none added) — then a shot's place in
 * the run is its place in the reference. Null for a run with no reference.
 */
export async function runReference(runId: string): Promise<{ url: string; sameTimeline: boolean } | null> {
  const [p] = await db
    .select({ url: socialProjects.referenceVideoUrl, seconds: socialProjects.durationS, runSeconds: runs.audioSeconds })
    .from(socialProjects)
    .innerJoin(runs, eq(runs.id, socialProjects.runId))
    .where(eq(socialProjects.runId, runId));
  if (!p?.url) return null;
  return { url: p.url, sameTimeline: Math.abs((p.runSeconds ?? 0) - p.seconds) <= 0.1 };
}

/** The reference video of a run's shots, when the run follows it second for second (the whole-video checks: the export). */
export async function qcReferenceFor(runId: string): Promise<string | null> {
  const r = await runReference(runId);
  return r?.sameTimeline ? r.url : null;
}

/** The shot fields that place it in the reference video. */
export interface ShotPlace {
  startS: number;
  endS: number;
  /** Its own stretch of the reference, stored when the run was made (lib/social/build.ts); null on older runs and added scenes. */
  refStartS?: number | null;
  refEndS?: number | null;
}

/**
 * Where a shot sits in the reference video: its own stretch, stored when the
 * run was made — a clone that skipped shots has another timeline, and
 * comparing its shot 3 with the reference's seconds of shot 3 measured
 * another shot — else, as before those were stored, its place in the run
 * when the run follows the reference second for second; else nothing.
 */
export function shotWindow(seg: ShotPlace, sameTimeline: boolean): { startS: number; endS: number } | null {
  if (seg.refStartS != null && seg.refEndS != null && seg.refEndS > seg.refStartS) return { startS: seg.refStartS, endS: seg.refEndS };
  return sameTimeline ? { startS: seg.startS, endS: seg.endS } : null;
}

/**
 * The export check's shots and reference (lib/social/exportQc.ts checkExport).
 * At another playback speed the shots sit elsewhere and the reference no
 * longer lines up: no reference. A run on the reference's timeline is checked
 * as before; one that skipped shots gives each shot its start in the
 * reference, and an older such run (no stretch stored) has no reference, as before.
 */
export async function exportReference(runId: string, segs: ShotPlace[], speed: number): Promise<{ shots: { startS: number; endS: number; refStartS?: number | null }[]; referenceUrl: string | null }> {
  const shots = segs.map((g) => ({ startS: g.startS / speed, endS: g.endS / speed }));
  if (speed !== 1) return { shots, referenceUrl: null };
  const r = await runReference(runId).catch(() => null);
  if (!r) return { shots, referenceUrl: null };
  if (r.sameTimeline) return { shots, referenceUrl: r.url };
  const starts = segs.map((g) => shotWindow(g, false)?.startS ?? null);
  if (!starts.some((v) => v != null)) return { shots, referenceUrl: null };
  return { shots: shots.map((s, i) => ({ ...s, refStartS: starts[i] })), referenceUrl: r.url };
}

/** A shot's reference video and its stretch of it (shotWindow), or null when it has none. */
export async function shotReferenceFor(seg: ShotPlace & { runId: string }): Promise<{ url: string; startS: number; endS: number } | null> {
  const r = await runReference(seg.runId);
  const w = r ? shotWindow(seg, r.sameTimeline) : null;
  return r && w ? { url: r.url, ...w } : null;
}

/** When a clone's shot starts with its product in place, which the reference reaches a moment in (video.ts settledStart); null otherwise. */
export async function settledOf(runId: string, refStartS: number, seconds: number): Promise<number | null> {
  const [p] = await db.select({ analysis: socialProjects.analysis }).from(socialProjects).where(eq(socialProjects.runId, runId));
  const a = p?.analysis as { detected?: { index: number; startS: number }[]; shots?: { index: number; settledS?: number | null }[] } | null | undefined;
  const at = a?.detected?.find((d) => Math.abs(d.startS - refStartS) < 0.05);
  return at ? settledStart(a?.shots?.find((s) => s.index === at.index)?.settledS, seconds) : null;
}

/** The seconds at each edge of a fitted clip that carry the app's own whip or flash (lib/social/transitions.ts). */
export function appTransition(post: ClipPost | null | undefined): AppTransition | null {
  const inS = Math.max(post?.whipInS ?? 0, post?.flashInS ?? 0);
  const outS = Math.max(post?.whipOutS ?? 0, post?.flashOutS ?? 0);
  return inS > 0 || outS > 0 ? { inS, outS } : null;
}

/** A stretch's fade to black at its end: how long before the end it is half dark, and how long it is black. Null = no fade. */
export interface EndFade {
  halfS: number;
  blackS: number;
}

/** Read from the mean luma of the stretch's last 1.2 s against its middle. */
export async function endFade(file: string, startS: number, seconds: number): Promise<EndFade | null> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'clip-dark-'));
  try {
    const fps = 30;
    const span = Math.max(0.3, seconds - 0.03);
    await ffmpeg(['-ss', Math.max(0, startS).toFixed(3), '-t', span.toFixed(3), '-i', file, '-an', '-vf', `fps=${fps},scale=16:28:flags=area,format=gray`, '-f', 'rawvideo', 'l.raw'], { cwd: dir });
    const raw = await readFile(path.join(dir, 'l.raw'));
    const size = 16 * 28;
    const luma = Array.from({ length: Math.floor(raw.length / size) }, (_, k) => raw.subarray(k * size, (k + 1) * size).reduce((n, v) => n + v, 0) / size);
    if (luma.length < 6) return null;
    const lit = Math.max(...luma.slice(Math.floor(luma.length * 0.2), Math.ceil(luma.length * 0.6)));
    if (lit < 20) return null;
    const tail = (limit: number) => {
      let n = 0;
      while (n < luma.length && luma[luma.length - 1 - n] < limit) n++;
      return Math.round((n / fps) * 100) / 100;
    };
    const halfS = tail(lit * 0.5);
    return halfS > 0 ? { halfS, blackS: tail(Math.max(3, lit * 0.06)) } : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Both fade out, ours to black clearly sooner: the picture is cut short (Longhorns shot 6: black for
 * 0.17 s where the reference is still fading). A note, not a remake: the fix is the app's own fade.
 */
export function fadeIssue(ours: EndFade | null, ref: EndFade | null): QcIssue | null {
  if (!ours || !ref || ours.blackS - ref.blackS < 0.1) return null;
  return { kind: 'ending_wrong', severity: 'minor', note: `the fade is over too soon: ours is black for its last ${ours.blackS.toFixed(2)}s, the reference for ${ref.blackS.toFixed(2)}s`, atS: null };
}

/** What the picture check must not take for a fault of the clip at its edges. */
function edgeNotes(t: AppTransition | null, seconds: number, dark: boolean): string[] {
  const out: string[] = [];
  if (t) {
    const where = [t.inS > 0 ? `the first ${t.inS.toFixed(2)}s` : null, t.outS > 0 ? `the last ${t.outS.toFixed(2)}s (from ${(seconds - t.outS).toFixed(2)}s)` : null].filter(Boolean).join(' and ');
    out.push(`TRANSITION: the app itself adds the reference's transition to OUR CLIP in ${where}: blur, a doubled or ghosted picture, a brighter picture and a quick zoom or tilt there are intended. Do not report them.`);
  }
  if (dark) out.push('ENDING: the REFERENCE itself fades to black at the end of this shot. A dark or black end of OUR CLIP is right; do not report it.');
  return out;
}

export async function checkClip(args: {
  clipUrl: string;
  /** The shot's place in the run; its length is what the clip must fill. */
  startS: number;
  endS: number;
  frameUrl: string;
  endFrameUrl?: string | null;
  photos: string[];
  motion: string;
  cameraFixed: boolean;
  /** A person's shot (measured motion allows bodies more freedom). */
  person?: boolean;
  referenceUrl?: string | null;
  /** Where the shot starts in the reference video (shotWindow): a clone that skipped shots is on its own timeline. Default startS. */
  referenceStartS?: number | null;
  /** The shot's place, to look up the template notes and product facts. */
  shot?: { runId: string; index: number } | null;
  /** The lettering marks to crop; read from the shot's saved frame check when not given (the QC eval passes them). */
  marks?: QcMark[] | null;
  /** The shot's clip edit: its whip and flash at the edges are the app's own, not faults of the clip. */
  post?: ClipPost | null;
  /** A script ad's shot (no reference video): checked against its own frame and motion, in its style. */
  ad?: { styleId: string | null } | null;
}): Promise<ClipQc> {
  const checkedAt = new Date().toISOString();
  const file = localPath(args.clipUrl);
  if (!file) return { verdict: 'warn', issues: [], checkedAt, error: 'clip is not a local file' };
  const seconds = args.endS - args.startS;
  const refStartS = args.referenceStartS ?? args.startS;
  const issues: QcIssue[] = [];
  let suggestion: PromptSuggestion | null = null;

  const length = await probeDuration(file).catch(() => 0);
  // A file with no video in it (Flow once handed back its sign-in page as the clip) is a failed clip, not a pass.
  if (!(length > 0)) {
    return { verdict: 'fail', issues: [{ kind: 'short_clip', severity: 'severe', note: 'the clip file holds no readable video', atS: null }], checkedAt, error: 'clip file is not a video' };
  }
  if (length < seconds - 0.05) {
    issues.push({ kind: 'short_clip', severity: 'minor', note: `${length.toFixed(2)}s for a ${seconds.toFixed(2)}s shot`, atS: null });
  }

  const transition = appTransition(args.post);
  // Measured against the reference (lib/social/clipMeasure.ts): timing, amount,
  // the settled end, jumps, drift. Free, no AI; runs even when the picture check is off.
  const refFile = args.referenceUrl ? localPath(args.referenceUrl) : null;
  const measure = refFile ? await measureClip(file, Math.min(seconds, length), { file: refFile, startS: refStartS }, { person: args.person, transition, plannedStill: args.cameraFixed, settledS: args.shot ? await settledOf(args.shot.runId, refStartS, seconds).catch(() => null) : null }).catch(() => null) : null;
  if (measure) issues.push(...measureIssues(measure));
  const refFade = refFile ? await endFade(refFile, refStartS, seconds) : null;
  const fade = refFade ? fadeIssue(await endFade(file, 0, Math.min(seconds, length)), refFade) : null;
  if (fade) issues.push(fade);
  // The person framed as in the reference (face size and place), measured: notes only (lib/social/faceMeasure.ts).
  if (refFile && args.person && faceCheckOn()) issues.push(...(await clipFaceIssues(file, refFile, refStartS, Math.min(seconds, length)).catch(() => [])));
  // The colours held from the start frame (no darkening, washing out or tint by the video model), measured: notes only (lib/social/gradeMeasure.ts).
  const startFrameFile = gradeCheckOn() && args.frameUrl ? localPath(args.frameUrl) : null;
  if (startFrameFile) issues.push(...(await clipGradeIssues(file, startFrameFile, Math.min(seconds, length)).catch(() => [])));

  if (ENABLED && !isMock()) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'clip-qc-'));
    try {
      const ours = await strip(file, 0, Math.min(seconds, length || seconds), dir, 'ours');
      const ref = args.referenceUrl ? localPath(args.referenceUrl) : null;
      const theirs = ref ? await strip(ref, refStartS, seconds, dir, 'ref').catch(() => null) : null;
      const closeUps = await closeUpBlocks(file, args.frameUrl, Math.min(seconds, length), args.shot ?? null, dir, args.marks);
      // With an end frame: the clip's last frames, where a switch into it shows.
      const last = args.endFrameUrl ? await lastMoments(file, length || seconds, dir).catch(() => null) : null;
      // The shot's contract from its plan (script ads have none).
      const must = args.ad ? [] : await mustFor(args.shot).catch(() => [] as ShotMust[]);
      const content: Anthropic.Beta.BetaContentBlockParam[] = [
        { type: 'text', text: 'START FRAME:' },
        await imageBlock(args.frameUrl),
      ];
      if (args.endFrameUrl) content.push({ type: 'text', text: 'END FRAME (where the clip should land):' }, await imageBlock(args.endFrameUrl));
      if (args.photos.length) {
        content.push({ type: 'text', text: 'PRODUCT PHOTOS:' });
        for (const p of args.photos.slice(0, 2)) content.push(await imageBlock(p));
      }
      if (theirs) content.push({ type: 'text', text: 'REFERENCE (12 moments):' }, jpeg(theirs));
      content.push(
        { type: 'text', text: 'OUR CLIP (same 12 moments):' },
        jpeg(ours),
        { type: 'text', text: `Asked of the clip: ${args.motion}\nCamera fixed: ${args.cameraFixed ? 'yes' : 'no'}` },
        ...(args.ad ? await adNotes(args.shot?.runId ?? '', args.ad.styleId, args.shot?.index ?? null) : await qcNotesFor(args.shot, 'clip').then((n) => notesText(n)).then((t) => (t ? [{ type: 'text' as const, text: t }] : []))),
        ...(must.length ? [{ type: 'text' as const, text: mustText(must) }] : []),
        ...edgeNotes(transition, seconds, refFade != null).map((text) => ({ type: 'text' as const, text })),
        ...closeUps,
        ...(last
          ? [
              { type: 'text' as const, text: `LAST MOMENTS of OUR CLIP (left to right at ${last.times.map((t) => t.toFixed(2) + 's').join(', ')}; the last is the clip's final frame):` },
              jpeg(last.data),
            ]
          : []),
      );
      const out = await structured<z.infer<typeof QcMustModel>>({ task: 'qc-clip', system: args.ad ? AD_QC_SYSTEM : QC_SYSTEM, content, format: must.length ? QcMustModel : QcModel, model: qcModel() });
      if (out.suggestion?.motion?.trim()) suggestion = { picture: null, motion: out.suggestion.motion.trim(), why: out.suggestion.why };
      const seen: QcIssue[] = out.issues.map((i) => ({
        kind: i.kind,
        severity: i.severity,
        note: i.note,
        atS: i.atS != null && i.atS >= 0 ? Math.round(Math.min(i.atS, seconds) * 100) / 100 : i.moment ? Math.round(((i.moment - 0.5) / MOMENTS) * seconds * 100) / 100 : null,
      }));
      for (const u of unmetMust(must, out.must)) seen.push({ kind: u.wrong ? 'other' : MUST_CLIP_KIND[u.must.kind], severity: u.severity, note: u.note, atS: null });
      // A motion finding the measured motion contradicts is marked, not dropped (clipMeasure.ts disputeIssues).
      issues.push(...disputeIssues(seen, measure));
    } catch (err) {
      const v = issues.some((i) => i.severity === 'severe') ? 'fail' : issues.length ? 'warn' : 'pass';
      return { verdict: v, issues, checkedAt, measure, error: err instanceof Error ? err.message : String(err) };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const verdict = issues.some((i) => i.severity === 'severe') ? 'fail' : issues.length ? 'warn' : 'pass';
  return { verdict, issues, suggestion: verdict === 'pass' ? null : suggestion, checkedAt, measure };
}

/** The flags a checked clip leaves on its segment (shown as badges). */
export function qcFlags(qc: ClipQc): string[] {
  return qc.verdict === 'pass' ? [] : [`qc_${qc.verdict}`];
}

const BoxModel = z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() });

const FrameQcModel = z.object({
  issues: z.array(
    z.object({
      kind: z.enum(FRAME_QC_KINDS),
      severity: z.enum(['severe', 'minor']),
      frame: z.enum(['start', 'end']),
      note: z.string().describe('What is wrong, in a few words ("the 49ers patch is on the sleeve; the product has it on the chest").'),
      direction: z.enum(['too_close', 'too_far']).nullable().describe('framing only: too_close = our product is larger / more cropped than in the reference; too_far = smaller. Null otherwise.'),
      box: BoxModel.nullable().describe('framing only: the whole product (garment with its hanger) in OUR frame, as fractions of the frame.'),
      referenceBox: BoxModel.nullable().describe('framing only: the same in the REFERENCE frame.'),
    }),
  ),
  suggestion: z
    .object({
      picture: z.string().nullable().describe('The whole new text of the PICTURE field, or null to keep it.'),
      endPicture: z.string().nullable().describe('The whole new text of the END FRAME PICTURE, or null to keep it.'),
      motion: z.string().nullable().describe('The whole new text of the MOTION field, or null to keep it.'),
      why: z.string().describe('Which words caused the defect and what changed, in one sentence.'),
    })
    .nullable()
    .describe('Only when a severe defect comes from the wording of PICTURE or MOTION; null otherwise.'),
  marks: z
    .array(z.object({ label: z.string().describe('What it is, in a few words ("back number 34", "chest patch", "label wordmark").'), box: BoxModel }))
    .describe('Up to 4 names, numbers, logos, patches or label texts of OUR product visible in OUR START frame, each with a tight box (fractions 0..1). Empty when none is visible.'),
});
/** With an end frame: whether one unbroken movement can lead from our start to our end (PAIR PATH). */
const PathModel = z.object({
  parts: z.string().describe('Each part of our product, the hand and the camera that differs between OUR START and OUR END: how it looks in each, and the movement that would take it from one to the other in the time given.'),
  verdict: z.enum(['possible', 'doubtful', 'impossible']),
  why: z.string().describe('The part that has no way across, or the hardest one, in one short sentence.'),
});
const FrameQcPairModel = FrameQcModel.extend({ path: PathModel });
const FrameQcMustModel = FrameQcModel.extend({ must: MustResultModel });
const FrameQcPairMustModel = FrameQcPairModel.extend({ must: MustResultModel });

const FRAME_QC_SYSTEM = `
You check AI-drawn frames for a product video before any video is made from
them. Each frame recreates a REFERENCE FRAME (a still of the video being
copied) with OUR PRODUCT instead of the reference's product. You get the
reference frame and our frame (and, for some shots, an end-frame pair), the
real product photos, and the instruction the frame was drawn from.

Compare our frame with the reference frame for composition, and with the
product photos for the product. List every defect:
  framing          the product clearly larger or smaller than in the reference
                   (more than ~15% of the frame), or parts the reference shows
                   cut off (hem, hanger, edges), or another camera angle
                   — say too_close or too_far, and give the product's box in
                   both frames (fractions 0..1: left, top, right, bottom)
  proportions      the garment not full-size or not draping like the
                   reference's (boxy, short, stiff, "like a child's"), or its CUT
                   unlike the product photos: body length against width, sleeve
                   length and where the sleeve ends, collar, placket, hem shape
                   (a long slim jersey drawn short and wide is severe)
  wrong_side       front instead of back or the reverse; front and back details
                   mixed in one view
  design_wrong     against the product photos: name or number spelled or drawn
                   wrong, team script wrong, a patch missing, wrong or on the
                   wrong part (chest vs sleeve, left vs right), trims, collar,
                   buttons or logos that the product does not have or lacks
  material_wrong   lettering stitched vs flat-printed unlike the product photos
                   or the instruction; or the FABRIC unlike the photos — compare
                   the product photos: smooth matte vs sheen, plain weave vs
                   mesh with visible holes / perforation / piqué. A smooth jersey
                   drawn as perforated mesh is severe (it was missed in every shot
                   of a clone).
  hands_or_set     hands, props, background or light clearly unlike the
                   reference. When a SAME-PLACE SHOT is given (our frame of
                   another shot filmed in the same place), our backdrop must be
                   the same surface as in it: another colour or tone, another
                   pile, weave or texture of "the same" backdrop (a lighter,
                   flatter grey fur) is a hands_or_set issue, severe when the cut
                   between the two shots would show it. Framing and product pose
                   may differ — only the backdrop, surface and light are compared.
  added_text       captions, watermarks, logos not on the product — including
                   the REFERENCE product's team or brand left anywhere in the
                   set: a logo or letter on banners, signs, props or a garment
                   in the background (an Astros "H" on the papel picado behind
                   a Longhorns jersey). That is severe; say where it is. OUR
                   product's team logo in the set is right, not added text.
  not_photographic looks illustrated or rendered, not a real photo
  pair_mismatch    (end frame only, frame "end") our START and END frames are
                   the first and last moment of ONE continuous clip: the video
                   model moves from one to the other, and where they disagree
                   it hard-cuts to the end mid-shot. Compare OUR start with OUR
                   end, against how the REFERENCE start changes into the
                   REFERENCE end. Report it when, between our two frames:
                   the backdrop, surface, props, light or colour tone differ
                   (another tone of the same fur, another hanger, a prop gone);
                   the camera is closer, wider or at another angle by clearly
                   more than the reference's own pair moves (an end ~25% closer
                   while the reference holds its framing is severe); the product
                   changes size, shape, colour or design beyond the turn the
                   reference makes; the person changes; or the end does NOT show
                   the change the reference's end shows (the product did not
                   turn, the hand did not come in) — the end is then useless.
                   Severe when the clip would visibly jump or miss the change.
                   A part of OUR product with no way from the start to the end
                   is judged in PAIR PATH, not here.

Severe = a viewer would notice it, or the video made from it would be wrong:
any wrong side, wrong number or name, a missing or misplaced patch, clearly
wrong framing or proportions, added text, an illustration. Minor = small
differences worth a look.

${PARTS_TO_CHECK}

BUYER TEST. Before calling a hands_or_set or other finding severe, ask: would a
shopper who sees this ad and then gets the product feel misled about it, or
would the video made from this frame visibly break (a cut to another backdrop,
a jump)? A difference only in a small prop, a hand's or the person's pose
detail, or the light, that does neither, is minor. Product findings (design,
lettering, side, fabric, cut) and framing keep the rules above.

OTHER BRANDS AND PEOPLE, BY DESIGN. Our frames leave off other brands' logos,
badges and emblems (a car's crest, a sign, someone else's clothes) and put an
ordinary person in place of anyone famous: a badge missing against the
reference is not a finding. The opposite is: another brand's logo or badge
drawn in our frame, above all a crooked, warped or misplaced one, is a
hands_or_set finding (severe when it is large or plainly wrong).

CROPPED LETTERING. In a close-up, a wordmark or number cut by the frame edge
shows only part of its letters (the "AS" of "TEXAS" at the bottom edge):
read it as that part of the wordmark the product has there, not as other
characters. Only a whole, uncropped letter or digit that reads wrong is a
defect.

PAIR PATH. Only when OUR END FRAME is given. The clip is one unbroken shot from
OUR START to OUR END in the TIME given, with only what MOTION describes. Put
the reference aside and follow each part of our product across: the collar and
its band, sleeves, hem, openings and closures, lid or cap, every letter,
number and patch, and the hand's grip.
  impossible  a part has no way across: it is there in one frame and gone in the
              other though nothing covers it and it did not leave the picture (a
              standing collar band that has vanished, a second layer appearing);
              cloth or an opening ends in another shape that takes folding,
              rolling, closing or re-tying (an open neck that has become a
              closed roll) — however much time there is, and also when MOTION
              asks for it; something lies in front in one frame and behind in
              the other; a letter, number or patch changes size against its
              neighbours on the same cloth
  doubtful    there is a way, but a part of the product has to tilt or bend the
              other way, or the hand lets go and grips again somewhere else
  possible    everything else: the camera moves closer, away or round, parts
              leave or enter the picture at its edge, the hand covers or
              uncovers something, a whole product is lifted, turned or slid, a
              hand comes in, moves or leaves — quickly too: fast is not hard
Cloth that simply hangs or creases a little differently is possible. That the
reference goes through the same change does not make it possible for a video
model.

SIDES. Work out which sleeve and which side is which before calling one wrong:
on a FRONT view the wearer's left is at image right; on a BACK view it is at
image left (the mirror). In a catalogue photo showing the front and the back
together, each sleeve is usually seen on only one of the two — read it from
the view that shows it. A sleeve the photos never show is not a defect. (A
back view's longhorn sleeve was called wrong because the check mirrored it.)

When the reference shows a part of the product that our product has somewhere
else (a sleeve patch that is a chest patch on ours), drawing our patch on the
reference's sleeve is design_wrong (severe) — say where it belongs.

LETTERING, ELEMENT BY ELEMENT. Look closely at the product photos; a very large
photo also comes cut into four zoomed quarters (PRODUCT PHOTO DETAIL).
For every name, number and script visible in our frame, find the same element
in the product photos (front number vs front number, back number vs back
number — they can differ) and compare its font style: plain vs ornate
(decorative cuts, inner shading, dots), outline colours and thickness, italic
or straight, letter shapes. A plain number where the photo's is ornate, or the
reverse, is design_wrong and severe — a wrong-font front "34" was missed when
only the whole small photo was looked at. Never call for a font, outline or
detail the photos do not show (a "standard block" number when the photo's
number is ornate made a suggestion that would have broken a right frame); when
an element is unreadable in the photos, leave it out. Our lettering is
right when it matches the photo's, even if it also resembles the reference
product's.

Not defects: our product's own design differing from the reference's product
(that is the point); small lighting differences; JPEG softness.

TALENT. When a TALENT portrait is given, the person in our frame must be that
person, NOT the one in the reference frame: a different face, hair and skin
from the reference is right. Our person keeping the reference person's face,
hairstyle or tattoos is severe (kind other, say "reference person's likeness");
a person unlike the talent portrait is severe too. Pose, gesture and place in
the frame still follow the reference.

PRODUCT FACTS and TEMPLATE NOTES, when given, come from the user and from
earlier clones of this template: a confirmed fact wins over what you read in
the photos (do not flag a frame for following it), and a note's known mistake
is checked first.

Return an empty list when the frames are right. Do not invent problems; when
unsure, leave it out.

SUGGESTION. Read the PICTURE text (what the frame was drawn from) and the MOTION
text (what the video will be asked to do). When a severe defect comes from
their wording — two parts of the text that disagree (a framing sentence about
the sleeve and a product view of the chest), a detail described wrongly, a
part of the reference product the new product does not have — rewrite the
field(s) so redrawing would get it right, and say why. Keep everything that is
right word for word (the recreate-image-1 preamble, percentages, camera,
lighting, the closing sentences); change only the words that cause the defect,
and keep MOTION consistent with the new PICTURE (what the hand touches, where
it stops). Defects a redraw or a zoom-out fixes without new words (the model
simply drifted) get no suggestion: return null.

PICTURE is the START frame's text only; the END FRAME PICTURE is rewritten in
endPicture. Never put one frame's text into the other's field.

USER-REPORTED, when given: problems the user saw on this shot that an earlier
check missed. Look for each one first; report it when the frame still has it.

MARKS. Also list where our START frame shows the product's names, numbers,
logos, patches or label text (at most 4, the largest first), each with a tight
box. The clip check crops these areas at full size to see lettering change, so
list them even when the frame is right.

${MUST_RULES} Only the product and talent items are given to you; give
each the frame (start or end) you graded it on.
`.trim();

/**
 * Our start/end pair against the reference's, measured (sameImage.ts edgeDifference): the
 * backdrop at the frame's edges and the overall light should change no more between our two
 * frames than between the reference's. Notes only (minor): the frame check's model judges
 * whether the clip would jump (pair_mismatch), and gets these numbers.
 */
export const PAIR_LIMITS = {
  /** Our edges change this much more than the reference's (grey 0–255), and at least twice as much. */
  edgeOver: 12,
  /** Our overall brightness moves this much more than the reference's. */
  brightnessOver: 12,
};

async function pairMeasure(start: string, end: string, refStart: string, refEnd: string): Promise<{ notes: FrameQcIssue[]; text: string } | null> {
  const [ours, ref] = await Promise.all([edgeDifference(start, end), edgeDifference(refStart, refEnd)]);
  if (!ours || !ref) return null;
  const f = (v: number) => v.toFixed(1);
  const notes: FrameQcIssue[] = [];
  if (ours.edge >= ref.edge + PAIR_LIMITS.edgeOver && ours.edge >= 2 * ref.edge) {
    notes.push({ kind: 'pair_mismatch', severity: 'minor', frame: 'end', note: `Measured: the backdrop at the edges changes ${f(ours.edge)} between our start and end frames, ${f(ref.edge)} in the reference — another set, tone or framing; the clip may jump to the end.` });
  }
  const light = Math.abs(ours.brightness - ref.brightness);
  if (light >= PAIR_LIMITS.brightnessOver) {
    notes.push({ kind: 'pair_mismatch', severity: 'minor', frame: 'end', note: `Measured: our end frame is ${ours.brightness > ref.brightness ? 'brighter' : 'darker'} than our start by ${f(light)} more than the reference's end is — the light changes between the pair.` });
  }
  return {
    notes,
    text: `edges change ours ${f(ours.edge)} vs reference ${f(ref.edge)}; brightness shift ours ${f(ours.brightness)} vs reference ${f(ref.brightness)}.`,
  };
}

/** The time a shot has for getting from its start frame to its end frame. */
async function shotSeconds(shot: { runId: string; index: number }): Promise<number | null> {
  const [s] = await db
    .select({ startS: segments.startS, endS: segments.endS })
    .from(segments)
    .where(and(eq(segments.runId, shot.runId), eq(segments.index, shot.index)));
  return s && s.endS > s.startS ? s.endS - s.startS : null;
}

/** Most product photos a run's shared block holds. */
const RUN_PHOTOS_MAX = 6;
const runPhotoCache = new Map<string, { at: number; urls: string[] }>();

/** Every product photo a run's shots use, in a fixed order (first use by shot), for the fork cache. */
async function runPhotos(runId: string): Promise<string[]> {
  const hit = runPhotoCache.get(runId);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.urls;
  const rows = await db.select({ index: segments.index, refUrls: segments.refUrls }).from(segments).where(eq(segments.runId, runId));
  rows.sort((a, b) => a.index - b.index);
  const urls = [...new Set(rows.flatMap((r) => r.refUrls ?? []))];
  runPhotoCache.set(runId, { at: Date.now(), urls });
  return urls;
}

/**
 * The frame check split for the plan's fork cache (lib/claudeCode/forkCache.ts): every product
 * photo of the run, numbered, is the part all its shots share (one base per run); the shot's own
 * blocks name which of them were picked for it, where its photos stood. Undefined (sent whole)
 * when the run has too many photos or the shot's are not among them.
 */
async function framesFork(
  runId: string,
  photos: string[],
  content: Anthropic.Beta.BetaContentBlockParam[],
  photoAt: number,
  photoBlocks: Anthropic.Beta.BetaContentBlockParam[],
): Promise<{ shared: Anthropic.Beta.BetaContentBlockParam[]; own: Anthropic.Beta.BetaContentBlockParam[] } | undefined> {
  const all = await runPhotos(runId).catch(() => [] as string[]);
  const mine = photos.slice(0, 4).map((p) => all.indexOf(p));
  if (!mine.length || all.length > RUN_PHOTOS_MAX || mine.some((i) => i < 0)) return undefined;
  const shared: Anthropic.Beta.BetaContentBlockParam[] = [
    { type: 'text', text: `ALL PRODUCT PHOTOS of our product (${all.length}), numbered. Each request below says which of them were picked for its shot; the others show the same product from other sides or closer.` },
  ];
  for (const [i, p] of all.entries()) shared.push({ type: 'text', text: `PRODUCT PHOTO ${i + 1}:` }, await imageBlock(p));
  // The zoomed quarters of a very large photo stay with the shot (rare: quartersAddDetail).
  const quarters = photoBlocks.slice(1 + photos.slice(0, 4).length);
  const names = mine.map((i) => `PRODUCT PHOTO ${i + 1}`).join(' and ');
  const own = [
    ...content.slice(0, photoAt),
    { type: 'text' as const, text: `PRODUCT PHOTOS: for this shot, ${names} (in the message before) — compare our product with ${mine.length > 1 ? 'these' : 'this one'} first.` },
    ...quarters,
    ...content.slice(photoAt + photoBlocks.length),
  ];
  return { shared, own };
}

/** Check a shot's drawn frames. Never throws: a check that fails says so in `error`. */
export async function checkFrames(args: {
  frameUrl: string;
  sceneUrl: string;
  endFrameUrl?: string | null;
  sceneEndUrl?: string | null;
  photos: string[];
  instruction: string;
  endInstruction?: string | null;
  /** The shot's Motion field, so a suggested Picture keeps it consistent. */
  motion?: string | null;
  /** The shot's place, to look up the template notes and product facts. */
  shot?: { runId: string; index: number } | null;
  /** The portrait of the person who replaces the reference's (replica.ts talentInstruction). */
  talentUrl?: string | null;
  /** Our frame of another shot filmed in the same place (lib/social/setFrames.ts): the backdrop must match it. */
  setUrls?: string[] | null;
  /** How long the start takes to become the end; read from the shot when left out. */
  seconds?: number | null;
}): Promise<FrameQc> {
  const checkedAt = new Date().toISOString();
  // The person framed as in the reference frame (face size and place), measured: notes only.
  const faceNotes = faceCheckOn() ? await frameFaceIssues(args.sceneUrl, args.frameUrl).catch(() => []) : [];
  // The pair measured: does our backdrop or light change between start and end more than the reference's does?
  const pair = args.endFrameUrl && args.sceneEndUrl ? await pairMeasure(args.frameUrl, args.endFrameUrl, args.sceneUrl, args.sceneEndUrl).catch(() => null) : null;
  const pairNotes = pair?.notes ?? [];
  if (!ENABLED || isMock()) return { verdict: faceNotes.length || pairNotes.length ? 'warn' : 'pass', issues: [...faceNotes, ...pairNotes], checkedAt };
  try {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [
      { type: 'text', text: 'REFERENCE FRAME:' },
      await imageBlock(args.sceneUrl),
      { type: 'text', text: 'OUR FRAME (start):' },
      await imageBlock(args.frameUrl),
    ];
    const hasEnd = Boolean(args.endFrameUrl && args.sceneEndUrl);
    const seconds = args.seconds ?? (hasEnd && args.shot ? await shotSeconds(args.shot).catch(() => null) : null);
    if (args.endFrameUrl && args.sceneEndUrl) {
      content.push(
        { type: 'text', text: 'REFERENCE END FRAME:' },
        await imageBlock(args.sceneEndUrl),
        { type: 'text', text: 'OUR END FRAME:' },
        await imageBlock(args.endFrameUrl),
      );
    }
    for (const u of (args.setUrls ?? []).slice(0, 1)) {
      content.push({ type: 'text', text: 'SAME-PLACE SHOT (our frame of another shot filmed in the same place — compare only the backdrop, surface and light):' }, await imageBlock(u));
    }
    // Areas the user boxed on this shot's frames, with what they said is wrong there, cut out at full size.
    if (args.shot) {
      const boxed = await regionMisses(args.shot.runId, args.shot.index).catch(() => []);
      for (const [k, m] of boxed.slice(0, 3).entries()) {
        const url = m.region.frame === 'end' ? args.endFrameUrl : args.frameUrl;
        const crop = url ? await regionCrop(url, m.region.box).catch(() => null) : null;
        if (crop) content.push({ type: 'text', text: `USER-MARKED AREA ${k + 1} of OUR ${m.region.frame.toUpperCase()} FRAME (${placeOf(m.region.box)}) — the user says: "${m.note}". Look at it first; if the frame drawn now still has it, report it as severe:` }, crop);
      }
    }
    // The product photos, the same for every shot of a run: the fork cache sends them once (fork below).
    const photoAt = content.length;
    const photoBlocks: Anthropic.Beta.BetaContentBlockParam[] = [{ type: 'text', text: 'PRODUCT PHOTOS:' }];
    for (const p of args.photos.slice(0, 4)) photoBlocks.push(await imageBlock(p));
    // A photo bigger than Claude sees whole also comes as zoomed quarters; smaller ones
    // gain nothing from them (quartersAddDetail).
    for (const [i, p] of args.photos.slice(0, 2).entries()) {
      if (!(await quartersAddDetail(p))) continue;
      const quarters = await photoQuarters(p).catch(() => []);
      if (quarters.length) photoBlocks.push({ type: 'text', text: `PRODUCT PHOTO ${i + 1} DETAIL (zoomed quarters: top-left, top-right, bottom-left, bottom-right):` }, ...quarters);
    }
    content.push(...photoBlocks);
    content.push({
      type: 'text',
      text:
        `PICTURE (the start frame was drawn from this):\n${args.instruction}` +
        (args.endInstruction ? `\n\nEND FRAME PICTURE:\n${args.endInstruction}` : '') +
        (args.motion ? `\n\nMOTION:\n${args.motion}` : '') +
        (hasEnd && seconds ? `\n\nTIME from the start frame to the end frame: ${seconds.toFixed(1)} s` : '') +
        (pair ? `\n\nPAIR MEASURED (grey difference 0–255): ${pair.text}` : ''),
    });
    const notes = notesText(await qcNotesFor(args.shot, 'frame'));
    if (notes) content.push({ type: 'text', text: notes });
    if (args.talentUrl) {
      content.push(
        { type: 'text', text: 'TALENT (the person who must appear instead of the reference\'s — a different face is RIGHT):' },
        await imageBlock(args.talentUrl),
      );
    }
    // The shot's contract: a frame shows the product and the person, not the motion.
    const must = await mustFor(args.shot, ['product', 'talent']).catch(() => [] as ShotMust[]);
    if (must.length) content.push({ type: 'text', text: mustText(must) });
    const out = await structured<z.infer<typeof FrameQcMustModel> & { path?: z.infer<typeof PathModel> }>({
      task: 'qc-frame',
      system: FRAME_QC_SYSTEM,
      content,
      fork: forkCacheOn() && args.shot ? await framesFork(args.shot.runId, args.photos, content, photoAt, photoBlocks) : undefined,
      format: hasEnd ? (must.length ? FrameQcPairMustModel : FrameQcPairModel) : must.length ? FrameQcMustModel : FrameQcModel,
      model: qcModel(),
    });
    const okBox = (b: { x0: number; y0: number; x1: number; y1: number } | null) =>
      b && b.x1 > b.x0 && b.y1 > b.y0 && [b.x0, b.y0, b.x1, b.y1].every((v) => v >= 0 && v <= 1) ? b : null;
    const fromModel = out.issues.filter((i) => (i.frame === 'start' && i.kind !== 'pair_mismatch') || args.endFrameUrl);
    // A measured note says what the model already reported as a pair mismatch: kept once, the model's.
    const measured = fromModel.some((i) => i.kind === 'pair_mismatch') ? [] : pairNotes;
    const issues: FrameQcIssue[] = [...faceNotes, ...measured, ...fromModel
      .map((i) => ({
        kind: i.kind,
        severity: i.severity,
        frame: i.frame,
        note: i.note,
        ...(i.kind === 'framing' ? { direction: i.direction, box: okBox(i.box), referenceBox: okBox(i.referenceBox) } : {}),
      }))];
    // No way from our start to our end: the clip would melt or cut across the gap (two pairs a
    // reviewer had passed by looks failed that way, 2026-12-27).
    if (out.path && out.path.verdict !== 'possible') {
      const severity = out.path.verdict === 'impossible' ? 'severe' : 'minor';
      issues.push({ kind: 'pair_mismatch', severity, frame: 'end', note: `${severity === 'severe' ? 'No movement leads from our start to our end' : 'A hard movement from our start to our end'}: ${out.path.why}` });
    }
    // An unmet contract item, on the frame it was graded on (an end frame only when there is one).
    for (const u of unmetMust(must, out.must)) {
      const frame = u.frame === 'end' && args.endFrameUrl ? 'end' : 'start';
      issues.push({ kind: u.wrong ? 'other' : u.must.kind === 'talent' ? 'character_wrong' : 'design_wrong', severity: u.severity, frame, note: u.note });
    }
    const verdict = issues.some((i) => i.severity === 'severe') ? 'fail' : issues.length ? 'warn' : 'pass';
    const s = out.suggestion;
    const suggestion =
      s && verdict === 'fail' && (s.picture?.trim() || s.motion?.trim() || (args.endInstruction && s.endPicture?.trim()))
        ? { picture: s.picture?.trim() || null, endPicture: (args.endInstruction && s.endPicture?.trim()) || null, motion: s.motion?.trim() || null, why: s.why }
        : null;
    return { verdict, issues, suggestion, marks: cleanMarks(out.marks), checkedAt };
  } catch (err) {
    return { verdict: 'warn', issues: pairNotes, checkedAt, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The frame check for any Social shot: a copied shot against its own
 * reference frame; a planned shot (fitToShot, no reference frame kept)
 * against the reference video's frame at the shot's start, when the run
 * follows the reference shot for shot. Null when there is nothing to compare
 * with — not a Social shot.
 */
export async function checkShotFrames(
  seg: {
    runId: string;
    index: number;
    startS: number;
    endS: number;
    refStartS?: number | null;
    refEndS?: number | null;
    sceneUrl: string | null;
    sceneEndUrl: string | null;
    fitToShot: boolean | null;
    refUrls: string[] | null;
    framePrompt: string;
    endFramePrompt: string | null;
    frameSubject?: string | null;
    animationSubject?: string | null;
    animationPrompt?: string | null;
  },
  frames: { frameUrl: string; endFrameUrl: string | null },
): Promise<FrameQc | null> {
  let scene = seg.sceneUrl;
  let sceneEnd = seg.sceneEndUrl;
  if (!scene && seg.fitToShot) {
    // The shot's own stretch of the reference (shotWindow), not its place in our timeline.
    const ref = await shotReferenceFor(seg).catch(() => null);
    if (!ref) return null;
    scene = await referenceFrame(ref.url, Math.min(ref.endS - 0.05, ref.startS + 0.06)).catch(() => null);
    sceneEnd = frames.endFrameUrl ? await referenceFrame(ref.url, Math.max(ref.startS, ref.endS - 0.1)).catch(() => null) : null;
  }
  if (!scene) return null;
  return checkFrames({
    shot: { runId: seg.runId, index: seg.index },
    frameUrl: frames.frameUrl,
    sceneUrl: scene,
    endFrameUrl: sceneEnd ? frames.endFrameUrl : null,
    sceneEndUrl: sceneEnd,
    photos: seg.refUrls ?? [],
    instruction: seg.frameSubject || seg.framePrompt,
    endInstruction: seg.endFramePrompt,
    motion: seg.animationSubject || seg.animationPrompt,
  });
}

/**
 * After the user saves a shot's prompts: a suggestion whose text the fields now
 * hold is marked taken, so the page stops offering it (it stayed up, and
 * pressing it again looked like a button that did nothing).
 */
export async function markSuggestionsTaken(segmentId: string): Promise<void> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg) return;
  const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim() === (b ?? '').trim();
  const taken = (s: PromptSuggestion | null | undefined) =>
    Boolean(
      s &&
        !s.appliedAt &&
        (!s.picture || same(s.picture, seg.frameSubject)) &&
        (!s.endPicture || same(s.endPicture, seg.endFramePrompt)) &&
        (!s.motion || same(s.motion, seg.animationSubject)),
    );
  const now = new Date().toISOString();
  const frameQc = seg.frameQc && taken(seg.frameQc.suggestion) ? { ...seg.frameQc, suggestion: { ...seg.frameQc.suggestion!, appliedAt: now } } : null;
  const qc = seg.qc && taken(seg.qc.suggestion) ? { ...seg.qc, suggestion: { ...seg.qc.suggestion!, appliedAt: now } } : null;
  if (frameQc || qc) {
    await db
      .update(segments)
      .set({ ...(frameQc ? { frameQc } : {}), ...(qc ? { qc } : {}) })
      .where(eq(segments.id, segmentId));
  }
}

/** The portrait of a shot's person (its character's identity frame), or null for a shot with nobody. */
export async function talentFor(seg: { runId: string; characterKey: string | null }): Promise<string | null> {
  if (!seg.characterKey) return null;
  const [c] = await db
    .select({ url: characters.identityFrameUrl })
    .from(characters)
    .where(and(eq(characters.runId, seg.runId), eq(characters.key, seg.characterKey)));
  return c?.url ?? null;
}

/** Check a shot's frames again as they stand (after its prompts changed), and save the result. */
export async function recheckFrames(segmentId: string): Promise<FrameQc | null> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg?.frameUrl) throw new Error('This shot has no frame to check.');
  const frames = { frameUrl: seg.frameUrl, endFrameUrl: seg.endFrameUrl };
  const frameQc = seg.sceneUrl
    ? await checkFrames({
        shot: { runId: seg.runId, index: seg.index },
        ...frames,
        sceneUrl: seg.sceneUrl,
        sceneEndUrl: seg.sceneEndUrl,
        photos: seg.refUrls ?? [],
        instruction: seg.frameSubject || seg.framePrompt,
        endInstruction: seg.endFramePrompt,
        motion: seg.animationSubject || seg.animationPrompt,
        talentUrl: await talentFor(seg),
        setUrls: await setFramesFor(seg).catch(() => []),
      })
    : seg.fitToShot
      ? await checkShotFrames(seg, frames)
      : await checkAdShotFrames(seg, frames);
  // A check that did not finish (Claude signed out, a vendor error) is not a result: the earlier
  // check and its findings are kept, and the caller is told (UI test 2026-12-01: a failed recheck
  // wiped three findings and the form said "Saved — checked again").
  if (frameQc?.error && !frameQc.issues.length) throw new Error(`The check did not finish: ${frameQc.error}`);
  if (frameQc) await db.update(segments).set(endFrameAgain(seg.frameQc, frameQc, seg.endFrameUrl)).where(eq(segments.id, segmentId));
  return frameQc;
}

/** Player names to keep out of a Social shot's video prompt (Flow refuses them; lib/providers/promptSafety.ts). */
export async function avoidNamesFor(runId: string): Promise<string[]> {
  const [p] = await db
    .select({ facts: socialProjects.productFacts, name: socialProjects.productName })
    .from(socialProjects)
    .where(eq(socialProjects.runId, runId));
  return p ? namesFrom(p.facts, p.name) : [];
}

// ── Script ads (VSL) ─────────────────────────────────────────────────────────
//
// No reference video to copy: a frame is checked against what it was asked
// for, the real product and the run's people; a clip against its own start
// frame and its motion. The same rules as the Social checks — report only,
// nothing redrawn or regenerated without the user.

const AD_FRAME_QC_SYSTEM = `
You check one AI-drawn frame of a scripted video ad before a video is made
from it. You get the frame (and its end frame, when the shot has one), the
real PRODUCT PHOTOS when the product is in the shot, pictures of the shot's
CHARACTER when a person recurs across the ad (an uploaded photo, the portrait
drawn for the ad, or their previous frame), the ad's STYLE, and the PICTURE
text the frame was drawn from.

List every defect:
  design_wrong      the product unlike the photos: the brand name or label text
                    misspelled, garbled or missing, the logo wrong, the
                    packaging shape, cap, colours or proportions changed
  character_wrong   the person is clearly not the character in the pictures
                    (face, age, hair, skin, build) — only when character
                    pictures are given
  prompt_mismatch   the picture is not what PICTURE asks: the wrong action,
                    place, object, number of people, product missing from a
                    shot that must show it
  hands_or_set      deformed hands (wrong number of fingers, fused, bent
                    impossibly), extra limbs, broken anatomy or objects
  added_text        captions, subtitles, watermarks or text the picture did not
                    ask for; gibberish text on signs or screens
  not_photographic  the look clearly unlike the STYLE (a cartoon in a
                    photographic style, or a photo in an illustrated one)
  proportions       the product or a person at an impossible size or shape
  other

Severe = a viewer would notice it on a phone, or the video made from it would
be wrong: a misspelled or garbled brand name, a wrong logo or packaging, a
different person, a missing product, a deformed hand in view, added text.
Minor = worth a look.

PRODUCT FACTS, when given, come from the user and win over what the photos
seem to show. Small label text the photos are too small to read is not a
defect when our frame's is plausible. Fine print a viewer cannot read on a
phone (letters under ~2% of the frame's height: "SINGLE SERVING" along a
sachet's bottom edge) is never severe — at most minor, and only when it is
clearly a different word; at tile size such text is easily misread (a
correct "SERVING" was read as "SERIVNG"). The style is intended: an illustrated
style is not "not photographic".

Return an empty list when the frame is right. Do not invent problems; when
unsure, leave it out.

SUGGESTION. When a severe defect comes from the wording of PICTURE or MOTION
(they ask for something the product does not have, two parts disagree, the
person is described differently from the character), rewrite the field(s) so
redrawing would get it right, keep everything else word for word, and say why.
A defect the image model made despite clear words gets no suggestion: return
null — a redraw is the fix.

USER-REPORTED, when given: problems the user saw on this shot that an earlier
check missed. Look for each one first; report it when the frame still has it.

MARKS. Also list where our START frame shows the product's names, numbers,
logos, patches or label text (at most 4, the largest first), each with a tight
box. The clip check crops these areas at full size to see lettering change, so
list them even when the frame is right.
`.trim();

const AD_QC_SYSTEM = `
You check one AI-generated video clip of a scripted ad before it is used. The
clip animates its START FRAME as MOTION asks. You get the start frame (and the
end frame it should land on, when it has one), the real PRODUCT PHOTOS when the
product is in the shot, 12 moments of the clip (left to right, top row then
bottom row), the motion asked for and the ad's STYLE.

List every defect. Severe = the clip cannot be used as is:
  product_changed  the product stops matching the start frame: label text or
                   logo garbling, changing or vanishing, packaging changing
                   shape or colour
  face_changed     a person's face or identity drifts away from the start frame
  extra_hands      hands, fingers or arms that appear from nowhere, more hands
                   than the people in shot can have
  hand_deformed    fingers melting, fusing, bending impossibly
  object_appeared  an object, person or text that pops in or out
  added_text       captions, subtitles or text not in the start frame
Minor = worth a look, usable:
  motion_mismatch  the clip does clearly not do what MOTION asks (the wrong
                   action, the camera moving when it should hold, nothing
                   happening)
  ending_wrong     it does not land on the end frame
  other            anything else odd
A severe kind can be minor when it is small and brief.

Severe means a viewer would notice it at normal size on a phone. Fine detail
simplifying a little between moments, motion blur, compression softness and
the small "Veo" watermark in a corner are not defects. The tiles are small: do
not read tile-size loss of detail as change. The style is intended.

PRODUCT FACTS, when given, come from the user and win over the photos.

USER-REPORTED, when given: problems the user saw on this shot that an earlier
check missed. Look for each one first, in every sheet; report it when the clip
still has it.

MARK CLOSE-UPS, when given: for each name, number, logo or patch of the
product, one sheet of six crops at full resolution — top-left is that area of
the START FRAME, then the same area of OUR CLIP at the times in its label. The
crop stays fixed while the product moves, so the mark sliding out of the crop
is not a change. Compare each crop with the start-frame crop: spelling, digits,
font, outline, patch design. Lettering that reads differently, garbles or
loses a part is product_changed — these crops show what the small tiles
cannot, so judge lettering from them.

SUDDEN CHANGES, when given: a detector marked up to three moments where one
area of OUR CLIP changes far more than the rest of the picture for a frame or
two — the kind of glitch that falls between the 12 moments. Each row is the
frame before, at and after, cropped around that area. Most are harmless (a
hand moving fast, a blink, a fold settling, a light flicker the reference also
has). Report only a defect you can see in the row — something popping in or
out, lettering morphing, a finger or hand appearing, a flash — with its time.
Each row also says what the numbers show on the frame after: FLASH — the
area changed for one frame and went back (a one-frame glitch); STEP — it
changed and stayed changed (something appeared, vanished or swapped places);
moving — it kept changing (fast motion, usually harmless). The label points,
the row decides: report what you see in it.

Return an empty list when the clip is clean. Do not invent problems; when
unsure whether something is a defect, leave it out.

SUGGESTION. When a defect comes from the wording of MOTION (it invites an
extra hand, asks for a move that turns the label away, asks for too much in a
short clip), rewrite MOTION so a new clip would get it right, keep what is right
word for word, and say why. A defect the video model made despite clear words
gets no suggestion: return null — a new take is the fix.
`.trim();

/** A script ad's confirmed facts: the notes on the run's product and character references. */
export async function adFactsFor(runId: string): Promise<string | null> {
  if (!runId) return null;
  const [run] = await db.select({ ids: runs.referenceIds }).from(runs).where(eq(runs.id, runId));
  if (!run?.ids?.length) return null;
  const refs = await db.select().from(references).where(inArray(references.id, run.ids));
  const lines = refs.filter((r) => r.notes?.trim()).map((r) => `${r.kind}${r.label ? ` "${r.label}"` : ''}: ${r.notes!.trim()}`);
  return lines.length ? lines.join('\n') : null;
}

function styleLine(styleId: string | null | undefined): string {
  const style = styleId ? getStyle(styleId) : undefined;
  return style ? `STYLE: ${style.name} — ${style.blurb}` : 'STYLE: photographic';
}

/**
 * Check a script ad's drawn frame(s) against what it was asked for, the
 * product photos and the shot's character pictures. Never throws.
 */
export async function checkAdFrames(args: {
  runId: string;
  /** The shot's place in the run (0-based), for the problems the user reported on it. */
  index?: number | null;
  frameUrl: string;
  endFrameUrl?: string | null;
  /** The pictures the frame was drawn with, by role (the order the image model got them). */
  refs: { url: string; role: 'product' | 'set' | 'character' | 'continuity' }[];
  instruction: string;
  motion?: string | null;
  styleId?: string | null;
}): Promise<FrameQc> {
  const checkedAt = new Date().toISOString();
  if (!ENABLED || isMock()) return { verdict: 'pass', issues: [], checkedAt };
  try {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [{ type: 'text', text: 'OUR FRAME (start):' }, await imageBlock(args.frameUrl)];
    if (args.endFrameUrl) content.push({ type: 'text', text: 'OUR END FRAME:' }, await imageBlock(args.endFrameUrl));
    const products = args.refs.filter((r) => r.role === 'product').map((r) => r.url);
    if (products.length) {
      content.push({ type: 'text', text: 'PRODUCT PHOTOS:' });
      for (const p of products.slice(0, 3)) content.push(await imageBlock(p));
      const quarters = await photoQuarters(products[0]).catch(() => []);
      if (quarters.length) content.push({ type: 'text', text: 'PRODUCT PHOTO 1 DETAIL (zoomed quarters):' }, ...quarters);
    }
    const people = args.refs.filter((r) => r.role === 'character' || r.role === 'continuity').map((r) => r.url);
    if (people.length) {
      content.push({ type: 'text', text: 'CHARACTER (the same person must appear):' });
      for (const p of people.slice(0, 2)) content.push(await imageBlock(p));
    }
    const facts = await adFactsFor(args.runId).catch(() => null);
    content.push({
      type: 'text',
      text:
        `${styleLine(args.styleId)}\n\nPICTURE (the frame was drawn from this):\n${args.instruction}` +
        (args.motion ? `\n\nMOTION:\n${args.motion}` : '') +
        (facts ? `\n\nPRODUCT FACTS (confirmed by the user):\n${facts}` : ''),
    });
    const missed = args.index != null ? await missesText(args.runId, args.index, 'frame').catch(() => null) : null;
    if (missed) content.push({ type: 'text', text: missed });
    const out = await structured<z.infer<typeof FrameQcModel>>({ task: 'qc-ad-frame', system: AD_FRAME_QC_SYSTEM, content, format: FrameQcModel, model: qcModel() });
    // Kinds that only mean something against a reference video are dropped.
    const issues: FrameQcIssue[] = out.issues
      .filter((i) => (i.frame === 'start' || args.endFrameUrl) && i.kind !== 'framing' && i.kind !== 'wrong_side' && i.kind !== 'material_wrong')
      .map((i) => ({ kind: i.kind, severity: i.severity, frame: i.frame, note: i.note }));
    const verdict = issues.some((i) => i.severity === 'severe') ? 'fail' : issues.length ? 'warn' : 'pass';
    const s = out.suggestion;
    const suggestion =
      s && verdict === 'fail' && (s.picture?.trim() || s.motion?.trim())
        ? { picture: s.picture?.trim() || null, endPicture: null, motion: s.motion?.trim() || null, why: s.why }
        : null;
    return { verdict, issues, suggestion, marks: cleanMarks(out.marks), checkedAt };
  } catch (err) {
    return { verdict: 'warn', issues: [], checkedAt, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The style and the user's facts, as the clip check of a script ad is told them. */
async function adNotes(runId: string, styleId: string | null, index: number | null): Promise<Anthropic.Beta.BetaContentBlockParam[]> {
  const facts = await adFactsFor(runId).catch(() => null);
  const isolated = runId ? Boolean(await arenaOf(runId).catch(() => null)) : false;
  const missed = runId && index != null && !isolated ? await missesText(runId, index, 'clip').catch(() => null) : null;
  return [{ type: 'text', text: styleLine(styleId) + (facts ? '\n\nPRODUCT FACTS (confirmed by the user):\n' + facts : '') + (missed ? '\n\n' + missed : '') }];
}

/** The pictures a script-ad shot is drawn against: its product photos and its character's. */
export async function adRefsFor(seg: {
  runId: string;
  refUrls: string[] | null;
  productInShot: boolean;
  characterKey: string | null;
}): Promise<{ url: string; role: 'product' | 'character' }[]> {
  const [run] = await db.select({ ids: runs.referenceIds }).from(runs).where(eq(runs.id, seg.runId));
  const refs = run?.ids?.length ? await db.select().from(references).where(inArray(references.id, run.ids)) : [];
  const products = seg.refUrls?.length ? seg.refUrls : seg.productInShot ? refs.filter((r) => r.kind === 'product').map((r) => r.url) : [];
  const people: string[] = [];
  if (seg.characterKey) {
    const [c] = await db.select().from(characters).where(and(eq(characters.runId, seg.runId), eq(characters.key, seg.characterKey)));
    if (c?.identityFrameUrl) people.push(c.identityFrameUrl);
    people.push(...refs.filter((r) => r.kind === 'character').map((r) => r.url));
  }
  return [...products.map((url) => ({ url, role: 'product' as const })), ...people.map((url) => ({ url, role: 'character' as const }))];
}

/** The frame check of a script-ad shot, with its pictures looked up. */
export async function checkAdShotFrames(
  seg: {
    runId: string;
    index?: number | null;
    refUrls: string[] | null;
    productInShot: boolean;
    characterKey: string | null;
    styleId: string | null;
    framePrompt: string;
    frameSubject?: string | null;
    animationSubject?: string | null;
    animationPrompt?: string | null;
  },
  frames: { frameUrl: string; endFrameUrl: string | null },
): Promise<FrameQc> {
  return checkAdFrames({
    runId: seg.runId,
    index: seg.index ?? null,
    ...frames,
    refs: await adRefsFor(seg),
    instruction: seg.frameSubject || seg.framePrompt,
    motion: seg.animationSubject || seg.animationPrompt,
    styleId: seg.styleId,
  });
}
