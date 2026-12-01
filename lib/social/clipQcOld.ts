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
import { imageBlock, isMock, photoQuarters, structured } from './analyze';
import { referenceFrame } from './build';
import { measureClip, measureIssues } from './clipMeasure';
import { FRAME_QC_KINDS, QC_KINDS, type ClipQc, type FrameQc, type FrameQcIssue, type PromptSuggestion, type QcIssue } from './clipQcTypes';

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
    }),
  ),
  suggestion: z
    .object({
      motion: z.string().describe('The whole new text of the MOTION field.'),
      why: z.string().describe('Which words caused the defect and what changed, in one sentence.'),
    })
    .nullable()
    .describe('Only when a defect comes from the wording of MOTION; null otherwise.'),
});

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
  object_appeared  an object, person or text that pops in or out
  added_text       captions, logos or text not in the start frame, or the
                   reference product's team logo appearing anywhere in the set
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

Camera: the clip has been edited — sped up to fit the shot and sometimes with
a slow push-in added — so a steady zoom across moments is a push, not a jump.
Call a jump only when two consecutive moments are clearly a different
composition (a cut). A camera move unlike the reference is minor.

Not defects: the small "Veo" watermark in a corner; hands that the reference
also has at that moment; motion blur and compression softness; the product
being our product rather than the reference's (that is the point); lighting
that follows the reference.

PRODUCT FACTS and TEMPLATE NOTES, when given, come from the user and from
earlier clones of this template: check the note's known mistakes first (a
fade that lights the name up, a hand that covers the patch), and take the
facts over what the photos seem to show.

Return an empty list when the clip is clean. Do not invent problems; when
unsure whether something is a defect, leave it out.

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

const jpeg = (data: Buffer): Anthropic.ImageBlockParam => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/jpeg', data: data.toString('base64') },
});

/**
 * What the checks are told beyond the pictures, for one shot of a run:
 * the template's notes (the whole template and this shot — what it must be,
 * the mistakes it invites) and the product facts the user confirmed on the
 * clone. Null parts when there are none (not a template run, nothing noted).
 */
export async function qcNotesFor(shot?: { runId: string; index: number } | null): Promise<{ template: string | null; product: string | null }> {
  if (!shot) return { template: null, product: null };
  const [p] = await db
    .select({ facts: socialProjects.productFacts, templateId: socialProjects.templateId })
    .from(socialProjects)
    .where(eq(socialProjects.runId, shot.runId));
  if (!p) return { template: null, product: null };
  let template: string | null = null;
  if (p.templateId) {
    const [t] = await db.select({ notes: socialTemplates.qcNotes, shots: socialTemplates.shots }).from(socialTemplates).where(eq(socialTemplates.id, p.templateId));
    const own = t ? [...t.shots].sort((a, b) => a.index - b.index)[shot.index]?.qcNotes : null;
    template = [t?.notes?.trim(), own?.trim() ? 'This shot: ' + own.trim() : null].filter(Boolean).join('\n') || null;
  }
  return { template, product: p.facts?.trim() || null };
}

/** The notes as text for a check's request, or nothing. */
export function notesText(notes: { template: string | null; product: string | null }): string {
  return [
    notes.product ? 'PRODUCT FACTS (confirmed by the user — true even where the photos are too small to show it):\n' + notes.product : null,
    notes.template ? 'TEMPLATE NOTES (what this shot must be, learned from earlier clones):\n' + notes.template : null,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The reference video of a run's shots, when the run follows it shot for shot. */
export async function qcReferenceFor(runId: string): Promise<string | null> {
  const [p] = await db
    .select({ url: socialProjects.referenceVideoUrl, seconds: socialProjects.durationS, runSeconds: runs.audioSeconds })
    .from(socialProjects)
    .innerJoin(runs, eq(runs.id, socialProjects.runId))
    .where(eq(socialProjects.runId, runId));
  if (!p || Math.abs((p.runSeconds ?? 0) - p.seconds) > 0.1) return null;
  return p.url;
}

export async function checkClip(args: {
  clipUrl: string;
  /** The shot's place in the run, which is the reference's when referenceUrl is set. */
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
  /** The shot's place, to look up the template notes and product facts. */
  shot?: { runId: string; index: number } | null;
  /** A script ad's shot (no reference video): checked against its own frame and motion, in its style. */
  ad?: { styleId: string | null } | null;
}): Promise<ClipQc> {
  const checkedAt = new Date().toISOString();
  const file = localPath(args.clipUrl);
  if (!file) return { verdict: 'warn', issues: [], checkedAt, error: 'clip is not a local file' };
  const seconds = args.endS - args.startS;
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

  // Measured against the reference (lib/social/clipMeasure.ts): timing, amount,
  // the settled end, jumps, drift. Free, no AI; runs even when the picture check is off.
  const refFile = args.referenceUrl ? localPath(args.referenceUrl) : null;
  const measure = refFile ? await measureClip(file, Math.min(seconds, length), { file: refFile, startS: args.startS }, { person: args.person }).catch(() => null) : null;
  if (measure) issues.push(...measureIssues(measure));

  if (ENABLED && !isMock()) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'clip-qc-'));
    try {
      const ours = await strip(file, 0, Math.min(seconds, length || seconds), dir, 'ours');
      const ref = args.referenceUrl ? localPath(args.referenceUrl) : null;
      const theirs = ref ? await strip(ref, args.startS, seconds, dir, 'ref').catch(() => null) : null;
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
        ...(args.ad ? await adNotes(args.shot?.runId ?? '', args.ad.styleId) : await qcNotesFor(args.shot).then((n) => notesText(n)).then((t) => (t ? [{ type: 'text' as const, text: t }] : []))),
      );
      const out = await structured<z.infer<typeof QcModel>>({ task: 'qc-clip', system: args.ad ? AD_QC_SYSTEM : QC_SYSTEM, content, format: QcModel });
      if (out.suggestion?.motion?.trim()) suggestion = { picture: null, motion: out.suggestion.motion.trim(), why: out.suggestion.why };
      for (const i of out.issues) {
        issues.push({
          kind: i.kind,
          severity: i.severity,
          note: i.note,
          atS: i.moment ? Math.round(((i.moment - 0.5) / MOMENTS) * seconds * 100) / 100 : null,
        });
      }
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
});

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
                   the zoomed quarters: smooth matte vs sheen, plain weave vs
                   mesh with visible holes / perforation / piqué. A smooth jersey
                   drawn as perforated mesh is severe (it was missed in every shot
                   of a clone).
  hands_or_set     hands, props, background or light clearly unlike the
                   reference
  added_text       captions, watermarks, logos not on the product — including
                   the REFERENCE product's team or brand left anywhere in the
                   set: a logo or letter on banners, signs, props or a garment
                   in the background (an Astros "H" on the papel picado behind
                   a Longhorns jersey). That is severe; say where it is. OUR
                   product's team logo in the set is right, not added text.
  not_photographic looks illustrated or rendered, not a real photo
  other

Severe = a viewer would notice it, or the video made from it would be wrong:
any wrong side, wrong number or name, a missing or misplaced patch, clearly
wrong framing or proportions, added text, an illustration. Minor = small
differences worth a look.

CROPPED LETTERING. In a close-up, a wordmark or number cut by the frame edge
shows only part of its letters (the "AS" of "TEXAS" at the bottom edge):
read it as that part of the wordmark the product has there, not as other
characters. Only a whole, uncropped letter or digit that reads wrong is a
defect.

SIDES. Work out which sleeve and which side is which before calling one wrong:
on a FRONT view the wearer's left is at image right; on a BACK view it is at
image left (the mirror). In a catalogue photo showing the front and the back
together, each sleeve is usually seen on only one of the two — read it from
the view that shows it. A sleeve the photos never show is not a defect. (A
back view's longhorn sleeve was called wrong because the check mirrored it.)

When the reference shows a part of the product that our product has somewhere
else (a sleeve patch that is a chest patch on ours), drawing our patch on the
reference's sleeve is design_wrong (severe) — say where it belongs.

LETTERING, ELEMENT BY ELEMENT. Product photos are often small catalogue shots,
so each one also comes cut into four zoomed quarters (PRODUCT PHOTO DETAIL).
For every name, number and script visible in our frame, find the same element
in the zoomed quarters (front number vs front number, back number vs back
number — they can differ) and compare its font style: plain vs ornate
(decorative cuts, inner shading, dots), outline colours and thickness, italic
or straight, letter shapes. A plain number where the photo's is ornate, or the
reverse, is design_wrong and severe — a wrong-font front "34" was missed when
only the whole small photo was looked at. Never call for a font, outline or
detail the photos do not show (a "standard block" number when the photo's
number is ornate made a suggestion that would have broken a right frame); when
an element is unreadable even in the quarters, leave it out. Our lettering is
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
`.trim();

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
}): Promise<FrameQc> {
  const checkedAt = new Date().toISOString();
  if (!ENABLED || isMock()) return { verdict: 'pass', issues: [], checkedAt };
  try {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [
      { type: 'text', text: 'REFERENCE FRAME:' },
      await imageBlock(args.sceneUrl),
      { type: 'text', text: 'OUR FRAME (start):' },
      await imageBlock(args.frameUrl),
    ];
    if (args.endFrameUrl && args.sceneEndUrl) {
      content.push(
        { type: 'text', text: 'REFERENCE END FRAME:' },
        await imageBlock(args.sceneEndUrl),
        { type: 'text', text: 'OUR END FRAME:' },
        await imageBlock(args.endFrameUrl),
      );
    }
    content.push({ type: 'text', text: 'PRODUCT PHOTOS:' });
    for (const p of args.photos.slice(0, 4)) content.push(await imageBlock(p));
    // Small catalogue photos hide font details: each also as zoomed quarters.
    for (const [i, p] of args.photos.slice(0, 2).entries()) {
      const quarters = await photoQuarters(p).catch(() => []);
      if (quarters.length) content.push({ type: 'text', text: `PRODUCT PHOTO ${i + 1} DETAIL (zoomed quarters: top-left, top-right, bottom-left, bottom-right):` }, ...quarters);
    }
    content.push({
      type: 'text',
      text:
        `PICTURE (the start frame was drawn from this):\n${args.instruction}` +
        (args.endInstruction ? `\n\nEND FRAME PICTURE:\n${args.endInstruction}` : '') +
        (args.motion ? `\n\nMOTION:\n${args.motion}` : ''),
    });
    const notes = notesText(await qcNotesFor(args.shot));
    if (notes) content.push({ type: 'text', text: notes });
    if (args.talentUrl) {
      content.push(
        { type: 'text', text: 'TALENT (the person who must appear instead of the reference\'s — a different face is RIGHT):' },
        await imageBlock(args.talentUrl),
      );
    }
    const out = await structured<z.infer<typeof FrameQcModel>>({ task: 'qc-frame', system: FRAME_QC_SYSTEM, content, format: FrameQcModel });
    const okBox = (b: { x0: number; y0: number; x1: number; y1: number } | null) =>
      b && b.x1 > b.x0 && b.y1 > b.y0 && [b.x0, b.y0, b.x1, b.y1].every((v) => v >= 0 && v <= 1) ? b : null;
    const issues: FrameQcIssue[] = out.issues
      .filter((i) => i.frame === 'start' || args.endFrameUrl)
      .map((i) => ({
        kind: i.kind,
        severity: i.severity,
        frame: i.frame,
        note: i.note,
        ...(i.kind === 'framing' ? { direction: i.direction, box: okBox(i.box), referenceBox: okBox(i.referenceBox) } : {}),
      }));
    const verdict = issues.some((i) => i.severity === 'severe') ? 'fail' : issues.length ? 'warn' : 'pass';
    const s = out.suggestion;
    const suggestion =
      s && verdict === 'fail' && (s.picture?.trim() || s.motion?.trim() || (args.endInstruction && s.endPicture?.trim()))
        ? { picture: s.picture?.trim() || null, endPicture: (args.endInstruction && s.endPicture?.trim()) || null, motion: s.motion?.trim() || null, why: s.why }
        : null;
    return { verdict, issues, suggestion, checkedAt };
  } catch (err) {
    return { verdict: 'warn', issues: [], checkedAt, error: err instanceof Error ? err.message : String(err) };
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
    const ref = await qcReferenceFor(seg.runId).catch(() => null);
    if (!ref) return null;
    scene = await referenceFrame(ref, Math.min(seg.endS - 0.05, seg.startS + 0.06)).catch(() => null);
    sceneEnd = frames.endFrameUrl ? await referenceFrame(ref, Math.max(seg.startS, seg.endS - 0.1)).catch(() => null) : null;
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
      })
    : seg.fitToShot
      ? await checkShotFrames(seg, frames)
      : await checkAdShotFrames(seg, frames);
  if (frameQc) await db.update(segments).set({ frameQc }).where(eq(segments.id, segmentId));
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
    const out = await structured<z.infer<typeof FrameQcModel>>({ task: 'qc-ad-frame', system: AD_FRAME_QC_SYSTEM, content, format: FrameQcModel });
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
    return { verdict, issues, suggestion, checkedAt };
  } catch (err) {
    return { verdict: 'warn', issues: [], checkedAt, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The style and the user's facts, as the clip check of a script ad is told them. */
async function adNotes(runId: string, styleId: string | null): Promise<Anthropic.Beta.BetaContentBlockParam[]> {
  const facts = await adFactsFor(runId).catch(() => null);
  return [{ type: 'text', text: styleLine(styleId) + (facts ? '\n\nPRODUCT FACTS (confirmed by the user):\n' + facts : '') }];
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
    ...frames,
    refs: await adRefsFor(seg),
    instruction: seg.frameSubject || seg.framePrompt,
    motion: seg.animationSubject || seg.animationPrompt,
    styleId: seg.styleId,
  });
}
