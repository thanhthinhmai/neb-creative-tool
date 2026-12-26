import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { imageDifference, stillTheReference, UNCHANGED_BELOW } from './sameImage';
import { FRAME_RULES } from '../domain/compose';
import { REAL_PHOTO } from './talent';
import os from 'node:os';
import path from 'node:path';
import type { ImageProvider } from '../providers';
import { run as ffmpeg, probeDuration } from '../render/ffmpeg';
import { removeLetterbox } from '../render/letterbox';
import { localPath, persistRemote, save } from '../storage';
import { composeAnimationPrompt } from '../domain/compose';
import { throwIfCancelled } from '../providers/cancel';
import type { ClipPost } from './templateTypes';
import { LIGHT_MOVES, nothingHappens, productChangesIn, productMoves, withoutCamera } from './motionText';
import { pathFilter, pathMiss, pullsOut, type CameraPoint } from './cameraPath';
import { addReferenceCamera } from './cameraShake';
import { startFromEnd } from './pullOut';
import type { Box } from './clipQcTypes';

/**
 * A copied shot: the reference shot, redrawn with OUR product in it.
 *
 * The image model gets the reference frame FIRST — the earlier references
 * dominate, and here the composition is the thing that must not move — then
 * our photos. The prompt says what each image is for, and what to change; the
 * rest of the frame is kept by instruction rather than described, because a
 * description of a set is always looser than the set.
 *
 * The last frame is redrawn the same way, from the reference's last frame and
 * the same photos (handed only our new first frame, the model copied its view
 * and a turning jersey ended on its front again), then edited to match our
 * first frame's backdrop, light and size (matchEndToStart, since 2026-12-07):
 * drawn on its own it came back closer or on another backdrop, and the clip
 * jump-cut to it. The
 * video model then moves from one frame to the other. Its clip (4s at the least) is then retimed to the shot's
 * exact length: trimming it would cut the motion off half way, before the
 * garment had turned.
 */

export interface ReplicaShot {
  framePrompt: string;
  sceneUrl: string;
  sceneEndUrl: string | null;
  /** Our photos for this shot, best first. */
  refUrls: string[] | null;
  needsEndFrame: boolean;
  /** The end frame's own instruction (a template's "its back faces the camera"); null = framePrompt. */
  endFramePrompt?: string | null;
  /**
   * The portrait of the person who stands in for the reference's (the run's
   * "talent" character, lib/queue/identity.ts). Without it a copied frame kept
   * the reference creator's own face, hair and tattoos — a real person in our
   * ad. Null for shots with nobody in them.
   */
  talentUrl?: string | null;
  /**
   * Frames already drawn for other shots of this video filmed in the same place
   * (segments.setRef, or the shots that point at this one). Each copied frame was
   * drawn on its own, so a redrawn shot came back on the "same" grey fur in another
   * tone and pile than the shots around it (customer feedback 2026-12-01): the set
   * frame is handed in as the backdrop to match.
   */
  setUrls?: string[] | null;
  /** The camera pulls out: how much of the end frame its start covers (pullOut.ts pullOutScale). The end is drawn first and the start cut from it. */
  pullOut?: number | null;
}

/** What a set frame is for, said after the frame's own instruction. */
export function setInstruction(first: number, count: number): string {
  const ids = count > 1 ? `images ${first} to ${first + count - 1}` : `image ${first}`;
  const are = count > 1 ? 'are other frames' : 'is another frame';
  return (
    `${ids[0].toUpperCase()}${ids.slice(1)} ${are} of this same video, filmed in the same place. The backdrop, surface, ` +
    `props and light must be the very same as in ${ids}: the same material and texture (the same fur, fabric, wood or ` +
    `paper, with the same pile, weave or grain), the same colour and tone, the same pattern — so the frames cut together ` +
    `without a jump. Take nothing else from ${ids}: the camera, the framing and the product's pose and position stay image 1's.`
  );
}

/**
 * A copied shot squeezed more than 6× (an 8s Veo clip into a 0.7–1.3s shot)
 * blurs its action into a jump. Its action is asked for in the first seconds
 * of the clip and only that stretch is kept — about 3× instead of 6–11×. Set
 * by hand on the first clones that needed it; now on every such shot.
 */
export function actionWindow(clipSeconds: number, shotSeconds: number, hasPerson = false, endFrame = false, motion = ''): ClipPost | null {
  if (!(shotSeconds > 0)) return null;
  // A person's gestures, smile and steps read as fast-forward above ~1.3×: a
  // try-on clone squeezed 2–3× looked jerky shot after shot. Their action is
  // asked for in real time and only that is kept. The floor is low (0.9s): a
  // 1.5s floor played a 0.8s hug shot at 1.9× next to 1.0–1.2× shots, and the
  // cut-to-cut change of pace read as "now fast, now slow" (Dodgers clone,
  // 2026-10-26). A very short shot is played at most ~1.3×.
  if (hasPerson) {
    // Two actions one after the other that end in a drawn pose need a little longer: asked for 1.5 s, the
    // model reached the pose at 1.7 s and the cut left it out (a tee pulled wide, 2026-12-25).
    const pace = endFrame && actsInTurn(motion) ? IN_TURN_PACE : REAL_TIME;
    const window = Math.min(clipSeconds, Math.max(MIN_PERSON_WINDOW, shotSeconds * pace));
    return window < clipSeconds - 0.05 ? { fromS: 0, toS: +window.toFixed(1), actionInWindow: true } : null;
  }
  // A product shot takes the first seconds of a short clip at real pace too (the
  // user's idea, 2026-12-24): a 4 s clip played 1.5–3× faster multiplied every
  // small tremble the model makes. Four shots made both ways, tremble (wobble.ts)
  // squeezed → real pace: 3.56 → 1.66, 1.68 → 0.50, 3.29 → 0.97, 0.33 → 0.58,
  // with the reference's amount of motion. Not when the clip must land on an end
  // frame (that is at the clip's end), not under MIN_PRODUCT_WINDOW (a dense action
  // in 0.6 s is no real pace), not on an 8 s model (Veo): untested there, and Veo
  // planned at its real length once made the detail shots look lifeless.
  if (!endFrame && clipSeconds < 8 && shotSeconds >= MIN_PRODUCT_WINDOW && shotSeconds * PRODUCT_PACE < clipSeconds - 0.05) {
    return { fromS: 0, toS: +(shotSeconds * PRODUCT_PACE).toFixed(3), actionInWindow: true };
  }
  if (clipSeconds / shotSeconds <= 6) return null;
  return { fromS: 0, toS: +Math.min(clipSeconds, Math.max(2, shotSeconds * 3)).toFixed(1), actionInWindow: true };
}

/**
 * A push-in up to this is added in the edit, along the reference's own path: the model makes 18–26% of
 * any small percentage it is asked for, 47% where 20% was asked (Longhorns shot 3, 2026-12-24), 57% for 37%
 * and 52% for 29% (Georgia, 2026-12-25). At 39% the lettering was still clean, small patch text slightly
 * soft; past half, the picture is too small a cut of a 720p clip.
 */
export const APP_ZOOM = 0.55;
/** The same without a measured path (an older analysis): an even ease only looks right on a small, even push. */
const SMALL_ZOOM = 0.2;
/** The edit may miss the reference's path by at most this share of the frame (a pan wider than the zoom leaves room for). */
const PATH_MISS = 0.04;
/** Zoom per second above which a push is fast: at real pace the model made it late and twice as far (one test clip, 23%/s; 16–17%/s was right). */
const FAST_ZOOM = 0.2;

/**
 * The edit a copied shot is planned with: its window, and who makes the reference's camera
 * move (user's decision, 2026-12-24). Planned before the clip exists, never put on a clip
 * that came out wrong — that one is made again.
 */
export function shotWindow(args: { clipSeconds: number; shotSeconds: number; hasPerson?: boolean; endFrame?: boolean; camera?: ShotCamera | null; motion?: string }): ClipPost | null {
  const { clipSeconds, shotSeconds, hasPerson = false, endFrame = false, camera } = args;
  const window = actionWindow(clipSeconds, shotSeconds, hasPerson, endFrame, args.motion);
  if (hasPerson || endFrame || !camera) return window;
  // The whole push made by the edit: the clip only has to hold still, so a short shot may take its first moments too.
  const zoomed = zoomWindow(clipSeconds, shotSeconds);
  if (zoomed && appCanZoom(camera)) return { ...zoomed, pushIn: +camera.zoom.toFixed(3), ...(camera.path ? { pushPath: camera.path } : {}), cameraPlan: 'edit-zoom' };
  if (!window || shotSeconds < MIN_PRODUCT_WINDOW) return window;
  if (Math.abs(camera.zoom) / shotSeconds > FAST_ZOOM) return { ...(actionWindow(clipSeconds, shotSeconds, false, true) ?? {}), cameraPlan: 'whole-clip' };
  return window;
}

/** The reference's measured camera, as far as the plan needs it (cameraMove.ts CameraMotion). */
type ShotCamera = { kind?: string; zoom: number; panX: number; panY: number; uneven?: boolean; path?: CameraPoint[] };

/** The first moments of a short clip at real pace, however short the shot: for a clip whose camera is locked and whose move the edit makes. */
export function zoomWindow(clipSeconds: number, shotSeconds: number): ClipPost | null {
  if (!(shotSeconds > 0) || clipSeconds >= 8 || shotSeconds * PRODUCT_PACE >= clipSeconds - 0.05) return null;
  return { fromS: 0, toS: +(shotSeconds * PRODUCT_PACE).toFixed(3), actionInWindow: true };
}

/** The edit can make this push without going soft or leaving the picture. */
function appCanZoom(camera: ShotCamera): boolean {
  // Judged still by the measurement: the small number left is noise, not a push to add.
  if (camera.kind === 'static' || camera.zoom < 0.015) return false;
  if (camera.path) return camera.zoom <= APP_ZOOM && pathMiss(camera.path) <= PATH_MISS;
  return camera.zoom <= SMALL_ZOOM && !camera.uneven && Math.max(Math.abs(camera.panX), Math.abs(camera.panY)) < 0.05;
}

/**
 * Whether a shot with an end frame gives it to the video model. A clip that must land on it is
 * used whole, squeezed 1.6–2.6×: every tremble is multiplied and a hand's stroke hurried
 * (Georgia shots 1 and 2, 2026-12-25). A hand's own action on a product that stays put needs no
 * landing picture; a product that turns, is lifted or unfolded does. The end frame is still
 * drawn, for the review.
 */
export function endFrameLeads(args: { clipSeconds: number; shotSeconds: number; motion: string; hasPerson?: boolean; camera?: ShotCamera | null; /** The plan's own word for it (schema.ts productChanges); the motion's words are read only without it. */ productChanges?: boolean | null }): boolean {
  if (args.hasPerson || !actionWindow(args.clipSeconds, args.shotSeconds)?.actionInWindow || args.shotSeconds < MIN_PRODUCT_WINDOW) return true;
  if (args.clipSeconds / args.shotSeconds < MILD_SQUEEZE) return true;
  if (pullsOut(args.camera)) return true;
  if (args.productChanges != null) return args.productChanges;
  return productChangesIn(args.motion);
}
/** A whole clip played up to this much faster still looks natural: the end frame stays. */
const MILD_SQUEEZE = 1.5;

/**
 * How much faster than real time a shot with a person is played (its window ÷ its length).
 * 1.0: the same pace in every shot; 1.2 made people look slightly hurried and,
 * mixed with hand-cut 1.0× shots, uneven.
 */
export const REAL_TIME = 1.0;
/** The same for actions in turn that end in a drawn pose: people read as fast-forward above this. */
const IN_TURN_PACE = 1.3;
/** "First she … Then she grabs …": a second action after the first, not "then settles" or "then holds still". */
export function actsInTurn(motion: string): boolean {
  return motion
    .split(/(?<=[.!?])\s+/)
    .some((s) => /\b(?:then|after that|next|finally)\b(?!\s+(?:\w+\s+){0,2}(?:settles?|holds?|stays?|rests?|stops?|pauses?|remains?|everything|nothing)\b)/i.test(s));
}
/** The shortest stretch of clip a person's shot is cut from: Veo needs a moment to start moving. */
export const MIN_PERSON_WINDOW = 0.9;
/**
 * How much faster than real time a product shot's window is played: 30 ÷ 24. The models make
 * 24 frames a second and the video has 30; at exactly real time every fifth frame is a repeat,
 * a steady stutter in a moving shot (seen frame by frame, 2026-12-24). At 1.25× each frame shows once.
 */
export const PRODUCT_PACE = 30 / 24;
/** The shortest product shot taken at real pace from the start of its clip (the shortest one tested: 1.3 s). */
export const MIN_PRODUCT_WINDOW = 1.2;

/** What the talent's portrait is for, said after the frame's own instruction. */
export function talentInstruction(imageNumber: number): string {
  return (
    `The person in image 1 is replaced by the person in image ${imageNumber}: their face, hairstyle and hair colour, ` +
    `skin tone and build are theirs, with no tattoos unless they have them — nothing of the face, hair or tattoos of the ` +
    `person in image 1 remains. They take exactly the pose, gesture, expression, gaze and hand positions of the ` +
    `person in image 1, in the same place in the frame, wear the same accessories on the head and face as image ${imageNumber} ` +
    `(sunglasses, glasses, cap), and wear our product. Image ${imageNumber} only shows who they are; ` +
    `ignore its background, clothes and framing. ${REAL_PHOTO}`
  );
}

/**
 * caption: the reference's on-screen text, verbatim, when the shot has one.
 * It is burned into the reference frame, and "remove any overlaid caption"
 * alone left it there — named, it goes. Our own text is added at render.
 */
export function composeReplicaPrompt(args: { swap: string; product: string; caption?: string | null }): string {
  const caption = args.caption?.trim();
  return [
    `Change only the product: ${args.swap.trim()}`,
    `Our product, exactly: ${args.product.trim()}`,
    caption
      ? `Image 1 has the caption "${caption}" overlaid on the video. Remove it completely and fill in what is behind it; ` +
        'add no other caption or overlay text.'
      : 'Add no caption or overlay text.',
    'Keep everything else in image 1 exactly as it is: the same framing and crop — the product fills exactly the same ' +
      'area of the frame, no zoom in or out — camera angle, lighting and colour, background and set, props, hands and ' +
      'their pose and position, depth of field and grain. Add nothing that is not in image 1: no extra hands, people ' +
      'or objects. Text printed on the product itself is part of the product. No trace of the original product, its ' +
      'team names, numbers, brand marks or logos may remain. Photorealistic, the same photograph.',
    FRAME_RULES,
  ].join('\n');
}

/**
 * The motion prompt of a copied shot. The vendor's clip is played back in the
 * shot's own length (fitClipToShot squeezes the whole clip in), so every
 * movement the model makes is sped up; it is told a factor, to move slower and
 * smaller — the 1.87s sewing shot that barely moves in the reference came out
 * as fabric dragged out of frame.
 *
 * The factor is the requested length over the shot (genSeconds, 4s), not the
 * clip a model really makes (Veo: always 8s, so the real speed-up is about
 * twice the one stated). Kept on purpose: measured against the reference
 * TikTok, this pairing gives its camera grammar — pushes of 20–50%, diagonal
 * slides, ~18° rolls, ending tight — on still products (the Dodgers clone).
 * Planning on the real 8s and cutting instead of squeezing (tried once) made
 * the detail shots creep 3–10% and look lifeless. Sped-up hands or people are
 * the risk of this pairing; say in the subject that the hands keep hold.
 *
 * No style fragment: the reference frame is the look. A still camera is said
 * here and also sent as camera_fixed.
 */
export function composeReplicaMotion(args: {
  subject: string;
  genSeconds: number;
  shotSeconds: number;
  cameraFixed: boolean;
  hasPerson?: boolean;
  /**
   * The stretch of the clip the edit keeps (post.fromS / post.toS): a very
   * short shot that uses only the start of the clip, so it is not squeezed
   * 14× (a 0.57s shot from an 8s clip). The action must happen inside it.
   */
  used?: { fromS?: number; toS?: number; cameraPlan?: ClipPost['cameraPlan'] } | null;
}): string {
  const editZoom = args.used?.cameraPlan === 'edit-zoom';
  const from = args.used?.fromS ?? 0;
  const to = args.used?.toS ?? null;
  const usedSeconds = to != null && to > from ? Math.min(to, args.genSeconds) - from : args.genSeconds;
  const partial = usedSeconds < args.genSeconds - 0.05;
  const speedup = args.shotSeconds > 0 ? usedSeconds / args.shotSeconds : 1;
  // Read as hands, and drawn into the shot (veoRisks.ts hand_held).
  // Only the camera drifts: a hand-held hanger or steamer is just that thing.
  const subject = args.subject
    .trim()
    .replace(/\bhand-?held\s+(?=(?!(?:camera|shot|feel|drift|look|phone|movement|motion|sway|shake|style|footage|framing|and|with|throughout|the|a|in|at|for|but|as|from)\b)[a-z])/gi, '')
    .replace(/\bhand-?held\b/gi, 'slightly drifting');
  const left = editZoom ? withoutCamera(subject) : subject;
  // Nothing is left to happen: told all the same that "the whole action starts at once", the model invented
  // one — a band of light sweeping over the product in 3 of 9 such clips (2026-12-25).
  const still = editZoom && nothingHappens(left);
  // The longer window of two actions in turn (actionWindow): done at natural pace, not slowed to fill it.
  const inTurn = Boolean(args.hasPerson) && partial && speedup > 1.15 && actsInTurn(subject);
  const steadyLight = (editZoom || args.cameraFixed) && !LIGHT_MOVES.test(args.subject);
  return composeAnimationPrompt({
    subject: [
      left,
      editZoom
        ? 'The camera is locked off on a tripod for the whole clip: no pan, push, zoom or drift, and the framing at the end is exactly the framing at the start. ' +
          (productMoves(left)
            ? 'The product makes only the move named above, once and in one direction, and then stays completely still: it never turns back or away.'
            : still
              ? 'The product stays as good as still.'
              : 'Only what is named above moves, everything else stays as good as still: a sway named above is a drift of a hair in one direction, never out and back.')
        : args.cameraFixed
          ? 'The camera does not move: no pan, push, zoom or drift.'
          : '',
      still ? 'This is a still photograph held on screen: every frame is the same as the first.' : '',
      steadyLight ? 'The light is fixed studio light: its brightness, direction, highlights and shadows stay exactly as in the first frame.' : '',
      partial && !still
        ? `Only seconds ${from.toFixed(1)}–${(from + usedSeconds).toFixed(1)} of this clip are used: the whole action starts at once and is finished inside that stretch, at a natural real-time pace, and then everything simply holds still until the clip ends.`
        : '',
      // At real pace the model pushed in 23–24% where 8–9% was asked.
      // This line did not cure that (24–26% again on two shots, 2026-12-24); the clips made with it did not tremble.
      partial && speedup <= PRODUCT_PACE + 0.05 && !editZoom && !args.cameraFixed && !args.hasPerson
        ? 'The camera is on a smooth, steady rail and travels only as far as stated above; a small move stays small, and it never goes back and forth.'
        : '',
      inTurn ? `The actions follow each other without a pause, and the last one has fully reached its final pose by second ${(from + usedSeconds * 0.8).toFixed(1)}.` : '',
      speedup > 1.15 && !still && !inTurn
        ? `That stretch is played ${speedup.toFixed(1)}× faster in the edit, so every movement in it must be ` +
          `${speedup.toFixed(1)}× slower and smaller than it should finally look, spread evenly over ${partial ? 'that stretch' : 'the whole clip'}.`
        : '',
    ]
      .filter(Boolean)
      .join(' '),
    hasPerson: args.hasPerson ? true : undefined,
  });
}

function guide(products: number): string {
  const lines = ['Image 1: the shot to reproduce — keep its composition, camera, set, lighting, hands and props exactly.'];
  if (products) {
    const ids = Array.from({ length: products }, (_, i) => `image ${2 + i}`).join(' and ');
    lines.push(
      `${ids[0].toUpperCase()}${ids.slice(1)}: photos of OUR product — reproduce its colours, lettering, numbers, patches, trims and logos exactly.`,
    );
  }
  return lines.join('\n');
}

/**
 * The fix for a frame drawn too close, run when the user asks for it (the
 * frame check's "Zoom out"): the drawn picture alone, told to step back.
 * Handed the reference as well ("image 2 shows the framing"), the model
 * redrew the same close-up.
 */
export async function zoomOutFrame(args: {
  url: string;
  /** The framing to reach, in words (from the template's frame instruction). */
  framing?: string | null;
  /** Where the product sits in the reference frame (from the frame check): the size to reach. */
  target?: Box | null;
  /** Where the product sits in this frame now (from the frame check). */
  box?: Box | null;
  /** The product photos: whatever comes into view (sleeves, hem) must match them, not be invented. */
  photos?: string[];
  /** The reference frame this one copies: the set (candles, flowers, banners) to continue into the border. */
  scene?: string | null;
  image: ImageProvider;
  aspectRatio: '9:16' | '1:1' | '16:9';
}): Promise<string> {
  const photos = (args.photos ?? []).slice(0, 2);
  const sceneNo = 2 + photos.length;
  const refs = (first: string) => [first, ...photos, ...(args.scene ? [args.scene] : [])];
  const design = photos.length
    ? `${photos.length === 1 ? 'Image 2 shows' : 'Images 2 and 3 show'} our product's design only (ignore their framing and background): every part of the product you draw must match it exactly — no patch, logo or graphic that it does not have there. `
    : '';
  // The set comes from the reference frame. Told only "add no props", the model
  // stripped the candles, flowers and banners the reference has; told nothing,
  // it invented rugs and cabinets.
  const set = args.scene
    ? `Image ${sceneNo} is the scene being copied — use it only for its set: continue the background with the same wall, rail and set dressing (candles, flowers, banners) as image ${sceneNo} has them around its product; ignore its product. Nothing that image ${sceneNo} does not have: no furniture, rugs or extra props. `
    : 'Continue the background as more of the same wall and backdrop already in image 1: no furniture, rugs or extra props. ';
  const close = 'Real photograph. No on-screen text, captions or watermarks.';

  // Guided: shrink the picture ourselves to the reference's size, on a gray
  // canvas, and ask only for the border to be filled. Asked to "zoom out" on
  // its own, the model stepped back by a different amount each time — once
  // not at all, once too far.
  const file = localPath(args.url);
  if (file && args.target && args.box) {
    const t = args.target;
    const b = args.box;
    const k = Math.min((t.x1 - t.x0) / (b.x1 - b.x0), (t.y1 - t.y0) / (b.y1 - b.y0));
    if (k < 0.97) {
      const scale = Math.max(0.45, k);
      const clamp = (v: number) => Math.min(1 - scale, Math.max(0, v));
      const ox = clamp((t.x0 + t.x1) / 2 - scale * ((b.x0 + b.x1) / 2));
      const oy = clamp((t.y0 + t.y1) / 2 - scale * ((b.y0 + b.y1) / 2));
      const dir = await mkdtemp(path.join(os.tmpdir(), 'zoom-out-'));
      try {
        const canvas = path.join(dir, 'canvas.png');
        await ffmpeg([
          '-i', file,
          '-vf', `scale=iw*${scale.toFixed(4)}:ih*${scale.toFixed(4)},pad=iw/${scale.toFixed(4)}:ih/${scale.toFixed(4)}:ow*${ox.toFixed(4)}:oh*${oy.toFixed(4)}:color=0x808080`,
          '-frames:v', '1', canvas,
        ]);
        const saved = await save({ data: await readFile(canvas), ext: 'png', key: `zoom-canvas|${args.url}|${scale.toFixed(3)}|${ox.toFixed(3)}|${oy.toFixed(3)}` });
        const out = await args.image.generate({
          prompt:
            'Image 1 is a photo inside a flat gray border: the border is the part of the scene not drawn yet. Fill the gray border so image 1 becomes one seamless photo. ' +
            'Keep everything already in the photo exactly where it is and at exactly its size — do not zoom, crop, move or redraw it. ' +
            'Where the product is cut off at the edge of the photo (its hem, sleeves, hanger), complete it in the border. ' +
            design +
            set +
            close,
          aspectRatio: args.aspectRatio,
          referenceUrls: refs(saved.url),
        });
        throwIfCancelled();
        return removeLetterbox(await persistRemote(out.imageUrl, 'jpg'));
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  // Without the numbers: the plain request.
  const out = await args.image.generate({
    prompt:
      'Image 1 is a photo. Zoom out image 1: the camera steps back so the same scene is seen wider. Keep the product, hanger, hands, set, props and lighting exactly as they are — ' +
      'same design, same details, same lettering — just smaller in the frame. ' +
      `${args.framing ? `The new framing: ${args.framing} ` : ''}` +
      design +
      set +
      close,
    aspectRatio: args.aspectRatio,
    referenceUrls: refs(args.url),
  });
  throwIfCancelled();
  return removeLetterbox(await persistRemote(out.imageUrl, 'jpg'));
}

/**
 * The fix for a frame drawn too far: crop in on our own pixels so the product
 * takes the size and place it has in the reference. Local and exact — nothing
 * is redrawn, so nothing drifts (each AI zoom redrew the whole picture and
 * invented what came into view). `box` and `referenceBox` are the product's
 * box in our frame and in the reference, as fractions (from the frame check).
 */
export async function cropFrameToReference(url: string, box: Box, referenceBox: Box): Promise<string> {
  const file = localPath(url);
  if (!file) throw new Error('The frame is not a local file.');
  // The smaller of the two ratios: the whole product stays in frame. A product
  // drawn shorter or boxier than the reference's cannot be cropped into its
  // shape — that part is a redraw.
  const scale = Math.min((referenceBox.x1 - referenceBox.x0) / (box.x1 - box.x0), (referenceBox.y1 - referenceBox.y0) / (box.y1 - box.y0));
  if (!(scale > 1.03)) throw new Error('The product is not smaller than in the reference: nothing to crop in. Redraw the frame instead.');
  if (scale > 1.8) throw new Error(`The product would need ${scale.toFixed(1)}× enlarging — too much for a crop to stay sharp. Redraw the frame instead.`);
  const w = 1 / scale;
  const clamp = (v: number) => Math.min(1 - w, Math.max(0, v));
  // The product's centre lands where the reference's is.
  const x = clamp((box.x0 + box.x1) / 2 - ((referenceBox.x0 + referenceBox.x1) / 2) * w);
  const y = clamp((box.y0 + box.y1) / 2 - ((referenceBox.y0 + referenceBox.y1) / 2) * w);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'frame-crop-'));
  try {
    const out = path.join(dir, 'crop.png');
    // Cropped by the same factor both ways (the aspect stays), then scaled back to the full size.
    await ffmpeg([
      '-i', file,
      '-vf', `crop=iw*${w.toFixed(4)}:ih*${w.toFixed(4)}:iw*${x.toFixed(4)}:ih*${y.toFixed(4)},scale=iw/${w.toFixed(4)}:ih/${w.toFixed(4)}:flags=lanczos`,
      '-frames:v', '1', out,
    ]);
    return (await save({ data: await readFile(out), ext: 'png', key: `crop-in|${url}|${scale.toFixed(3)}|${x.toFixed(3)}|${y.toFixed(3)}` })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** The framing a template frame instruction asks for, if it states one. */
export function framingOf(instruction: string | null | undefined): string | null {
  return instruction?.match(/Framing to keep exactly as in image 1: ([\s\S]*?) Image 2 only/)?.[1] ?? null;
}

export async function drawReplicaFrames(args: {
  shot: ReplicaShot;
  image: ImageProvider;
  aspectRatio: '9:16' | '1:1' | '16:9';
  /** Called before each vendor call (the editor counts them on its job). */
  beforeCall?: () => Promise<void>;
  /** The start frame is drawn (the end may follow): shots that take it as their set can start. */
  onStart?: (frameUrl: string) => void;
}): Promise<{ frameUrl: string; endFrameUrl: string | null }> {
  const { shot, image, aspectRatio } = args;
  const allPhotos = (shot.refUrls ?? []).filter(Boolean).slice(0, 2);
  // Last, so the instruction's "image 2 is our product" still holds.
  const talent = shot.talentUrl ? [shot.talentUrl] : [];
  const budget = image.maxRefs ?? 4;

  const draw = async (scene: string, instruction: string, setFrames: string[]) => {
    await args.beforeCall?.();
    // Within what the model takes (Flow: 3): the detail photo gives way to the set
    // frame, and the set frame to the reference, the product and the person.
    let photos = allPhotos;
    let set = setFrames.filter(Boolean).slice(0, 2);
    if (set.length && 1 + photos.length + talent.length + set.length > budget && photos.length > 1) photos = photos.slice(0, 1);
    set = set.slice(0, Math.max(0, budget - 1 - photos.length - talent.length));
    const template = instruction.startsWith('Image 1 is a real photograph.');
    const own = template ? instruction : `${guide(photos.length)}\n\n${instruction}`;
    const parts = [own];
    if (talent.length) parts.push(talentInstruction(photos.length + 2));
    if (set.length) parts.push(setInstruction(photos.length + talent.length + 2, set.length));
    const out = await image.generate({
      // A template's instruction says what each image is itself; the guide's
      // "reproduce its lettering and numbers exactly" in front of it made the
      // model zoom onto the jersey to show them.
      prompt: parts.join('\n\n'),
      aspectRatio,
      referenceUrls: [scene, ...photos, ...talent, ...set],
    });
    // A result that arrives after a stop is dropped, not saved.
    throwIfCancelled();
    // Template shots drift into close-ups about half the time. Not fixed here:
    // the frame check reports it and the user chooses Zoom out (zoomOutFrame)
    // or Redraw — every new image is their call.
    return removeLetterbox(await persistRemote(out.imageUrl, 'jpg'));
  };
  // The model sometimes hands the reference frame back untouched (its product, its caption):
  // drawn again once, then refused, so no clip is ever made from the reference itself.
  const drawChecked = async (scene: string, instruction: string, setFrames: string[] = []) => {
    for (let attempt = 1; ; attempt++) {
      const url = await draw(scene, instruction, setFrames);
      const diff = await imageDifference(scene, url);
      if (diff == null || diff >= UNCHANGED_BELOW) return url;
      // A close edit reads as low as a handed-back copy (sameImage.ts): look before refusing it.
      const still = await stillTheReference({ sceneUrl: scene, url, photos: allPhotos });
      if (still === false) return url;
      console.warn(`[replica] the image model returned the reference frame unchanged (difference ${diff.toFixed(1)})${attempt < 2 ? ': drawing again' : ''}`);
      if (attempt >= 2) throw new Error('The image model returned the reference frame unchanged (our product was never drawn in). Redraw again, or change the picture text.');
    }
  };
  if (shot.pullOut && shot.needsEndFrame && shot.sceneEndUrl) {
    const end = await drawChecked(shot.sceneEndUrl, shot.endFramePrompt || shot.framePrompt, shot.setUrls ?? []);
    const start = await startFromEnd({ endUrl: end, sceneUrl: shot.sceneUrl, sceneEndUrl: shot.sceneEndUrl, instruction: shot.framePrompt, scale: shot.pullOut, image, aspectRatio, beforeCall: args.beforeCall }).catch((err) => {
      throwIfCancelled();
      console.warn(`[replica] pull-out: the start could not be cut from the end frame, drawing it on its own: ${err instanceof Error ? err.message : err}`);
      return null;
    });
    const frameUrl = start ?? (await drawChecked(shot.sceneUrl, shot.framePrompt, [end]));
    args.onStart?.(frameUrl);
    return { frameUrl, endFrameUrl: end };
  }
  // The start against the set frames of the shots around it.
  const frameUrl = await drawChecked(shot.sceneUrl, shot.framePrompt, shot.setUrls ?? []);
  args.onStart?.(frameUrl);
  if (!(shot.needsEndFrame && shot.sceneEndUrl)) return { frameUrl, endFrameUrl: null };
  const sceneEnd = shot.sceneEndUrl;
  // The end against the reference's last frame, with our start as the set frame: this keeps our
  // product's design on the side that turns into view (the Navy back's small patches).
  const drawn = await drawChecked(sceneEnd, shot.endFramePrompt || shot.framePrompt, [frameUrl]);
  if (!matchEndToStart()) return { frameUrl, endFrameUrl: drawn };
  // Then matched to our start, so the pair is one place and the clip does not jump to it.
  const matched = await matchEnd({ drawnEnd: drawn, frameUrl, sceneUrl: shot.sceneUrl, sceneEndUrl: sceneEnd, photos: allPhotos, image, aspectRatio, beforeCall: args.beforeCall }).catch((err) => {
    console.warn(`[replica] matching the end frame to the start failed, keeping it as drawn: ${err instanceof Error ? err.message : err}`);
    return null;
  });
  return { frameUrl, endFrameUrl: matched ?? drawn };
}

/**
 * On (owner's go, 2026-12-07): the end frame is drawn a second time as an edit of our START
 * frame (image 1), with the end drawn from the reference (image 2) as the guide to the product's
 * side, design and hands — the same backdrop, props, light, tone, hanger and size as the start,
 * moved only as the reference's own pair moves. Drawn on its own from the reference's last
 * frame, the end came back closer, on another tone of backdrop or another hanger, and the video
 * model drifted and then hard-cut to it mid-shot (Texas Longhorns, 2026-12-02/03).
 * Tested 2026-12-07 on Rays s6, 49ers s4, Navy s4, Book Nook s2 (docs/end-from-start, Codex):
 *   - the end straight from our start + photos: pair matched, but the Navy back lost its
 *     collar and sleeve patches (once blank);
 *   - the drawn end as image 1, "match it to image 2": the model hardly changed it;
 *   - this order: every patch kept, edge change vs our start 6.0 / 18.3 (was 11.1 / 36.4,
 *     the reference's 8.4 / 17.5), the vest's size and sheen back to the start's.
 * Two calls per end frame (COPIED_END_FRAME_CALLS). Off = the end as drawn from the reference.
 *
 * OFF after the clip test the same day (Rays s6, Flow Veo 3.1 Fast, 8 s, same start and motion):
 * with the matched end, Veo ignored it until the last frame — once a made-up back ("ICANE 15")
 * and a second turn, once "PLAYER 00" for the whole clip and then a hard cut to the end frame on
 * the last frame; with the end as drawn from the reference it turned once and landed on it.
 * The frame measure said the matched pair was closer; the clips said otherwise. Kept as a switch.
 */
export function matchEndToStart(): boolean {
  return false;
}

/**
 * Below this the matched end is our start frame handed back (sameImage.ts scale). Far under
 * UNCHANGED_BELOW: a right end frame keeps most of the start (a hand coming into a corner can
 * read 2–5), so only a near-copy is caught here; an end that misses the change is the frame
 * check's to report (pair_mismatch).
 */
const PAIR_UNCHANGED_BELOW = 1.5;

export function matchEndInstruction(args: { refPair: boolean; photos: number }): string {
  const photoFirst = args.refPair ? 5 : 3;
  const photoIds = args.photos > 1 ? `Images ${photoFirst} and ${photoFirst + 1} show` : `Image ${photoFirst} shows`;
  return [
    'Image 1 is a real photograph: the FIRST moment of one continuous video shot. Draw the LAST moment of that same shot — ' +
      'the same photograph a few seconds later, as if the camera kept rolling.',
    'Image 2 shows how our product must look at that last moment: which side faces the camera, how far it has turned, and every ' +
      'name, number, patch, logo, trim and colour on that side exactly where image 2 has them (small patches at the collar and on the ' +
      'sleeves included); also where the hands and arm are (a hand let go or coming in). But image 2 was photographed separately: ' +
      'its size, framing, backdrop, light, hanger and fabric sheen are wrong. Take from image 2 only the product\'s side and design and the hands.',
    'Everything else stays exactly as in image 1: the backdrop, wall, surface and props and where each sits; the light, its direction ' +
      'and the colour tone; the hanger and the rail; the person, their face, hair, skin and clothes; the fabric\'s look and sheen; and ' +
      'the product\'s size, shape, length and drape.',
    args.refPair
      ? 'Images 3 and 4 are the first and last moment of the reference shot this one copies. The camera framing and the product\'s ' +
        'size and place are image 1\'s, changed only as much as image 4 differs from image 3 (if the reference camera holds still, they ' +
        'are exactly image 1\'s). Take nothing else from images 3 and 4: not their product, set, person or face.'
      : 'The camera position, lens, framing and crop, and the product\'s size and place in the frame, are image 1\'s.',
    args.photos ? `${photoIds} our product's design: the product must still match it.` : '',
    'It must look like a real photograph of a real full-size product. No on-screen text, captions or watermarks.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * The drawn end frame edited to match our start frame (matchEndToStart). Throws when the model
 * hands back our start unchanged twice; the caller then keeps the end as drawn.
 */
export async function matchEnd(args: {
  drawnEnd: string;
  frameUrl: string;
  sceneUrl: string;
  sceneEndUrl: string;
  photos: string[];
  image: ImageProvider;
  aspectRatio: '9:16' | '1:1' | '16:9';
  beforeCall?: () => Promise<void>;
}): Promise<string> {
  const budget = args.image.maxRefs ?? 4;
  // The drawn end and our start always; the reference pair (how the camera moves) next; a photo when there is room (Flow takes 3).
  const refPair = budget >= 4;
  const photos = args.photos.slice(0, Math.max(0, Math.min(1, budget - (refPair ? 4 : 2))));
  const prompt = matchEndInstruction({ refPair, photos: photos.length });
  const refs = [args.frameUrl, args.drawnEnd, ...(refPair ? [args.sceneUrl, args.sceneEndUrl] : []), ...photos];
  for (let attempt = 1; attempt <= 2; attempt++) {
    await args.beforeCall?.();
    const out = await args.image.generate({ prompt, aspectRatio: args.aspectRatio, referenceUrls: refs });
    throwIfCancelled();
    const url = await removeLetterbox(await persistRemote(out.imageUrl, 'jpg'));
    const fromStart = await imageDifference(args.frameUrl, url);
    if (fromStart != null && fromStart < PAIR_UNCHANGED_BELOW) {
      console.warn(`[replica] matched end frame came back as our start frame unchanged (difference ${fromStart.toFixed(1)})`);
      continue;
    }
    return url;
  }
  throw new Error('the image model handed back the start frame unchanged twice');
}

/**
 * The vendor's clip, played back in exactly `seconds`: sped up (or slowed) as
 * a whole, so it starts on the first frame and lands on the last. Squeezing,
 * not cutting, is what gives copied detail shots the reference's strong camera
 * moves (see composeReplicaMotion).
 */
const FIT_VERSION = 'v5'; // v3: post recipes, longer end hold
/** The flash's peak, as eq brightness (0.11 ≈ +28 of 255 luma). */
const FLASH = 0.11;

/** A zoom drawn at this many moments per frame, averaged: the streaks of a real fast zoom, not a double image. */
const WHIP_SUB = 16;
const zoomStreak = (z: string) =>
  `zoompan=z='${z}':d=${WHIP_SUB}:fps=${30 * WHIP_SUB}:s=\${W}x\${H}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)',tmix=frames=${WHIP_SUB},select='eq(mod(n,${WHIP_SUB}),${WHIP_SUB - 1})',setpts=N/30/TB,fps=30`;

/** The ffmpeg filter chain for a fitted clip: the post's stretch, played in `seconds`, with its push and fade. */
/**
 * The setpts expression of a re-timed stretch (post.warp): each frame's time in
 * the shot from its time T in the stretch, linear between knots. A knot that
 * repeats a clip second leaves a gap in shot time, which fps=30 fills by
 * repeating the frame — a hold. Null when the knots do not make a rising map.
 */
export function warpExpr(warp: [number, number][], fromS: number): string | null {
  // Knots by clip second, strictly rising: a hold keeps its first shot time, the next knot carries the later one.
  const k: [number, number][] = [];
  for (const [o, s] of warp) {
    if (!Number.isFinite(o) || !Number.isFinite(s)) return null;
    const rel = s - fromS;
    const last = k[k.length - 1];
    if (last && (rel < last[1] - 1e-6 || o < last[0] - 1e-6)) return null;
    if (last && rel <= last[1] + 1e-6) continue;
    k.push([o, rel]);
  }
  if (k.length < 2) return null;
  const seg = (i: number) => {
    const [o0, s0] = k[i];
    const [o1, s1] = k[i + 1];
    return `${o0.toFixed(4)}+(T-${s0.toFixed(4)})*${((o1 - o0) / (s1 - s0)).toFixed(6)}`;
  };
  // The last segment's slope carries on past the last knot (the tail the tpad holds).
  let expr = seg(k.length - 2);
  for (let i = k.length - 3; i >= 0; i--) expr = `if(lt(T,${k[i + 1][1].toFixed(4)}),${seg(i)},${expr})`;
  return expr;
}

export function fitFilter(length: number, seconds: number, post?: ClipPost | null, aspect = 16 / 9): string {
  const from = Math.max(0, Math.min(length, post?.fromS ?? 0));
  const to = Math.max(from + 0.1, Math.min(length, post?.toS ?? length));
  const span = to - from;
  const warped = post?.warp?.length ? warpExpr(post.warp, from) : null;
  const f = warped
    ? [`trim=${from.toFixed(3)}:${to.toFixed(3)}`, 'setpts=PTS-STARTPTS', `setpts='(${warped})/TB'`]
    : [`trim=${from.toFixed(3)}:${to.toFixed(3)}`, `setpts=(PTS-STARTPTS)*${(seconds / span).toFixed(6)}`];
  // Slowed down (the stretch is shorter than the shot): new frames are made
  // between the vendor's, or a slow glide plays as a stutter. A re-timed stretch
  // holds on purpose and is not interpolated.
  if (!warped && post?.interpolate && span < seconds * 0.95) {
    f.push('minterpolate=fps=30:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1');
  } else {
    f.push('fps=30');
  }
  if (post?.pushIn && post.pushIn > 0) {
    // Easing in: slow at first, as a dolly starts. The picture's corners are moved by parts of a
    // pixel (perspective): zoompan steps from pixel to pixel, a fine tremble even drawn at 1.8×.
    const frames = Math.max(1, Math.round(seconds * 30) - 1);
    // Enlarged once, cleanly, before the push cuts into it: the video is delivered at 1080 anyway.
    f.push('scale=${W}:${H}:flags=lanczos');
    const own = pathFilter(post.pushPath, frames, aspect);
    const out = `(1-1/(1+${post.pushIn.toFixed(4)}*pow(min(on/${frames},1),1.35)))`;
    const [x0, x1, y0, y1] = [`W*0.5*${out}`, `W-W*0.5*${out}`, `H*0.45*${out}`, `H-H*0.55*${out}`];
    f.push(own ?? `perspective=x0='${x0}':y0='${y0}':x1='${x1}':y1='${y0}':x2='${x0}':y2='${y1}':x3='${x1}':y3='${y1}':interpolation=cubic:sense=source:eval=frame`);
  }
  // The last frame held a moment: fps rounding can drop it, and a clip one frame short is a black frame at the cut.
  f.push('tpad=stop_mode=clone:stop_duration=0.5');
  // A zoom transition, as four references draw it (Astros, 49ers ×2, Vice City; 2026-12-25): the shot
  // before pushes in over its last `whipOutS`; the new one opens at about half size, its edges
  // mirrored outwards, streaked by the zoom, and grows into place in `whipInS`. It used to open 30%
  // larger and shrink, with a double image. Only that stretch is reworked (split, then joined back).
  if (post?.whipInS && post.whipInS > 0) {
    const d = post.whipInS.toFixed(3);
    const n = Math.max(2, Math.round(post.whipInS * 30)) * WHIP_SUB;
    // Three by three mirrored copies, cut to twice the picture: at zoom 2 it is the picture itself.
    f.push(
      `split[wa][wb];[wa]trim=0:${d},setpts=PTS-STARTPTS,split=3[m1][m2][m3];[m1]hflip[l];[m3]hflip[r];[l][m2][r]hstack=3,split=3[k1][k2][k3];[k1]vflip[u];[k3]vflip[v];[u][k2][v]vstack=3,crop=iw*2/3:ih*2/3,` +
        `${zoomStreak(`2*(1-0.45*pow(max(0,1-on/${n - 1}),2))`)}[wa2];[wb]trim=start=${d},setpts=PTS-STARTPTS[wb2];[wa2][wb2]concat=n=2:v=1:a=0`,
    );
  }
  if (post?.whipOutS && post.whipOutS > 0) {
    const st = Math.max(0, seconds - post.whipOutS).toFixed(3);
    const n = Math.max(2, Math.round(post.whipOutS * 30)) * WHIP_SUB;
    f.push(
      `split[oa][ob];[oa]trim=0:${st},setpts=PTS-STARTPTS[oa2];[ob]trim=start=${st},setpts=PTS-STARTPTS,${zoomStreak(`1+0.3*pow(min(on/${n - 1},1),3)`)}[ob2];[oa2][ob2]concat=n=2:v=1:a=0`,
    );
  }
  // A flash transition (the Longhorns reference, 2026-11-17): +~28 luma at the cut, settling in ~0.4 s.
  if (post?.flashInS && post.flashInS > 0) {
    f.push(`eq=brightness='${FLASH.toFixed(3)}*pow(max(0\\,1-t/${post.flashInS.toFixed(3)})\\,1.5)':eval=frame`);
  }
  if (post?.flashOutS && post.flashOutS > 0) {
    const st = Math.max(0, seconds - post.flashOutS);
    f.push(`eq=brightness='${(FLASH / 2).toFixed(3)}*max(0\\,(t-${st.toFixed(3)})/${post.flashOutS.toFixed(3)})':eval=frame`);
  }
  if (post?.fadeOutS && post.fadeOutS > 0) {
    f.push(`fade=t=out:st=${Math.max(0, seconds - post.fadeOutS).toFixed(3)}:d=${post.fadeOutS.toFixed(3)}`);
  }
  // Interpolation can start the stream a frame late; -t then cuts the end short.
  f.push('setpts=PTS-STARTPTS');
  return f.join(',');
}

/**
 * `camera`: where the shot sits in the reference, for post.handheld — the
 * reference's camera path is put on the fitted clip (lib/social/cameraShake.ts).
 */
export async function fitClipToShot(
  videoUrl: string,
  seconds: number,
  post?: ClipPost | null,
  camera?: { referenceFile: string; referenceStartS: number } | null,
): Promise<string> {
  const fitted = await fitOnly(videoUrl, seconds, post);
  if (!post?.handheld || !camera) return fitted;
  return addReferenceCamera({ clipUrl: fitted, referenceFile: camera.referenceFile, referenceStartS: camera.referenceStartS, seconds }).catch(() => fitted);
}

async function fitOnly(videoUrl: string, seconds: number, post?: ClipPost | null): Promise<string> {
  const file = localPath(videoUrl);
  if (!file || !(seconds > 0)) return videoUrl;
  const length = await probeDuration(file);
  const hasPost = Boolean(post && (post.fromS || post.toS || post.pushIn || post.fadeOutS || post.flashInS || post.flashOutS || post.whipInS || post.whipOutS || post.warp?.length));
  if (!(length > 0) || (!hasPost && Math.abs(length - seconds) < 0.05)) return videoUrl;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-fit-'));
  try {
    const out = path.join(dir, 'fit.mp4');
    let [w, h] = post?.pushIn || post?.whipInS || post?.whipOutS ? await videoSize(file) : [9, 16];
    let vf = fitFilter(length, seconds, post, h / w);
    if (vf.includes('${W}')) {
      if (post?.pushIn && Math.min(w, h) < 1080) [w, h] = [w, h].map((v) => Math.round((v * 1080) / Math.min(w, h) / 2) * 2);
      vf = vf.replaceAll('${W}', String(w)).replaceAll('${H}', String(h));
    }
    // By frame count, not -t: interpolated frames are not on an exact 1/30s grid, and -t came out two frames short.
    await ffmpeg(['-i', file, '-an', '-vf', vf, '-frames:v', String(Math.round(seconds * 30)), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'veryfast', out]);
    // Versioned: storage reuses any file whose key matches, so a fix to how the
    // clip is fitted would otherwise keep serving the old one.
    const key = `social-fit:${FIT_VERSION}|${videoUrl}|${seconds.toFixed(3)}${hasPost ? `|${JSON.stringify(post)}` : ''}${post?.whipInS || post?.whipOutS ? '|whip3' : ''}${post?.pushIn ? '|zoom3' : ''}`;
    return (await save({ data: await readFile(out), ext: 'mp4', key })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function videoSize(file: string): Promise<[number, number]> {
  const info = await ffmpeg(['-i', file, '-f', 'null', '-t', '0.01', '-']).catch((e: { stderr?: string }) => e.stderr ?? '');
  const m = String(info).match(/, (\d{2,5})x(\d{2,5})[, ]/);
  return m ? [Number(m[1]), Number(m[2])] : [720, 1280];
}
