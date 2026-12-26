import { z } from 'zod';
import { MUST_KINDS } from './clipQcTypes';

/**
 * What the Social flow asks Claude for, and stores. Two documents:
 *
 *   ReferenceAnalysis  the reference video, shot by shot — what each shot shows,
 *                      what moves in it, which parts of the product it shows.
 *   ClonePlan          the same video for OUR product: each shot redrawn with
 *                      our product in it, which of our photos the image model
 *                      gets for it, and the photos still missing.
 */

export const SHOT_KINDS = [
  'product_detail', // close-up of a detail (patch, cuff, stitching, label)
  'product_full', // the whole product, no person (flat lay, hanger, mannequin, still life)
  'worn', // a person wearing / holding / using it
  'lifestyle', // setting, mood, people, the product incidental or absent
  'text_card', // a frame that is mostly text or graphics
] as const;

export const PRODUCT_VIEWS = [
  'front',
  'back',
  'detail',
  'worn',
  'flat_lay',
  'packaging',
  'other',
] as const;

export const TEXT_POSITIONS = ['top', 'middle', 'bottom'] as const;
/** How much moves in a shot. A copy that moves more than its reference is the most visible way to get it wrong. */
export const MOTION_AMOUNTS = ['still', 'subtle', 'moderate', 'large'] as const;
export const TEXT_SIZES = ['small', 'medium', 'large'] as const;

export const ReferenceShot = z.object({
  index: z.number().int().describe('The shot index exactly as given.'),
  kind: z.enum(SHOT_KINDS),
  subject: z.string().describe('What is in frame, concretely, in one sentence.'),
  framing: z.string().describe('e.g. extreme close-up, close-up, medium, wide, overhead.'),
  cameraMove: z.string().describe('How the camera or subject moves: static, push-in, pan, handheld, spin, etc.'),
  action: z
    .string()
    .describe(
      'What happens through the shot: hands, product, person, camera, including what starts and ends inside it. Concrete, one or two sentences, and no bigger than it is: if almost nothing moves, say so.',
    ),
  beats: z
    .array(
      z.object({
        fromS: z.number().describe('Seconds into the shot.'),
        toS: z.number(),
        what: z.string().describe('What moves, where it starts, which way it goes, what it passes over, where it stops. A hold is a beat too ("holds still").'),
      }),
    )
    .describe('The movement in order, from THROUGH THE SHOT, OPENING and FAST PART: 1–5 beats covering the whole shot. One beat for one steady move or a still shot.'),
  settledS: z
    .number()
    .nullish()
    .describe('Only for a shot with OPENING tiles where the PRODUCT itself swings, turns or drops into place and then holds: seconds into the shot when it is in place. Null otherwise.'),
  motionAmount: z
    .enum(MOTION_AMOUNTS)
    .describe('still = almost nothing moves; subtle = small slow movement; moderate = a clear action; large = the subject or camera travels far.'),
  cameraStill: z
    .boolean()
    .describe('True when the camera does not move (fixed, or only the faintest handheld drift). False for any pan, push, tilt or follow, a slow or small one included (see the MEASURED camera line).'),
  productDetails: z
    .array(z.string())
    .describe('Each part of the product this shot shows, e.g. "front, full garment", "left sleeve patch, close", "cuff trim".'),
  onScreenText: z.string().describe('Any text overlaid on the frame, verbatim; empty string if none. Text that changes within the shot is written part by part with an arrow: "first line → next line" (never " / ").'),
  textPosition: z.enum(TEXT_POSITIONS).nullable().describe('Where the on-screen text sits; null if none.'),
  textSize: z
    .enum(TEXT_SIZES)
    .nullable()
    .describe('small = an ordinary social caption, capital letters under 3% of the frame height; medium = 3-5%; large = over 5%. Null if none.'),
  textY: z
    .number()
    .nullable()
    .describe('Centre of the text line, as a fraction of the frame height from the top (0.1 = a tenth of the way down). Null if none.'),
  textHeight: z
    .number()
    .nullable()
    .describe('Height of one capital letter, as a fraction of the frame height (0.02 = 2%). Null if none.'),
  purpose: z.string().describe('What the shot does in the edit: hook, reveal, detail, social proof, CTA...'),
  viewNeeded: z.enum(PRODUCT_VIEWS).nullable().describe('Which product view this shot mainly shows; null if none.'),
});

export const ReferenceAnalysis = z.object({
  summary: z.string().describe('Two sentences: what the video is and how it sells.'),
  pacing: z.string().describe('Cut rhythm, e.g. "fast, ~0.8s cuts on the beat, slows for the hero".'),
  look: z.string().describe('Lighting, colour, backgrounds and overall visual style.'),
  musicMood: z.string().describe('Implied music mood/tempo from the edit; the audio itself is not available.'),
  shots: z.array(ReferenceShot),
});
export type ReferenceAnalysis = z.infer<typeof ReferenceAnalysis>;

/**
 * replicate  the reference shot redrawn with OUR product: its first (and last)
 *            frame go to the image model with our photos, then the video model
 *            moves between them. The default — the point of Social is the same
 *            video, for another product.
 * photo      a camera move over one of our photos.
 * ai         a new scene from a prompt.
 * text       a text card.
 */
export const SHOT_METHODS = ['replicate', 'photo', 'ai', 'text'] as const;
export const PHOTO_MOVES = ['push-in', 'pull-out', 'pan-left', 'pan-right', 'pan-up', 'pan-down'] as const;

/** What a shot must show to pass (lib/social/clipQcTypes.ts ShotMust): graded item by item by the frame and clip checks. */
export const MustModel = z
  .array(
    z.object({
      kind: z.enum(MUST_KINDS),
      text: z.string().describe('One statement a checker can verify by looking, with names and numbers spelled out.'),
    }),
  )
  .describe(
    'replicate shots: 3–6 things a checker must see for this shot to pass. product = a name, number, logo, patch, colour or part and which side it is on; talent = when a face shows, that the person is our talent from the talent portrait; motion = the moves in order, the camera, hands; ending = where the shot lands. Empty for text cards.',
  );

export const ShotSpec = z.object({
  method: z
    .enum(SHOT_METHODS)
    .describe('replicate = the reference shot redrawn with OUR product; photo = motion over one of OUR photos; ai = new scene; text = text card.'),
  photoIndex: z.number().int().nullable().describe('Our photo that best shows what this shot shows; null for text.'),
  detailPhotoIndex: z
    .number()
    .int()
    .nullable()
    .describe('replicate/ai: a second photo, of a detail this shot shows close (patch, trim, back lettering); null if none.'),
  swap: z
    .string()
    .describe(
      'replicate: what in the reference frame becomes what of OUR product, precisely ("the cream jersey becomes our navy jersey; ' +
        'the sugar-skull sleeve patch becomes our star patch"). Only what changes. Empty otherwise.',
    ),
  useEndFrame: z
    .boolean()
    .describe('replicate: true when the last frame shows something the first does not (the garment turns, a hand moves in or out), so it is redrawn too; false when only the camera pushes in, zooms or pans; true for a pull-out that ends on parts the first frame does not show.'),
  photoMove: z.enum(PHOTO_MOVES).nullable().describe('Camera move over the photo, for photo shots.'),
  framePrompt: z
    .string()
    .describe(
      'replicate: a complete prompt for an image model that gets only our product photos (never the reference) — the reference first frame described exactly (camera, framing, lens, light, set, props, hands) with OUR product in it, its key details named. ai: the starter frame, subject and composition only. Empty for text cards.',
    ),
  motionPrompt: z
    .string()
    .describe(
      'replicate: for an image-to-video model that starts from that frame — what moves in the scene, how much, in what order over the shot, as in the reference. No camera here (cameraPrompt). Exactly "Nothing moves." when only the camera moves or nothing does. ai: ONE small action. Empty otherwise.',
    ),
  // Optional here: suggestions, extra scenes and plans saved before it have none.
  sameSetAs: z.number().int().nullable().optional(),
  productChanges: z.boolean().optional(),
  stateStart: z.string().optional(),
  stateEnd: z.string().optional(),
  hasPerson: z.boolean().describe('True if a face is visible in the shot (hands alone do not count).'),
  overlayText: z
    .string()
    .describe('On-screen text for this shot in OUR words, spelled with every accent the language needs (Día, not Dia), no emoji; empty string for none.'),
  overlayPosition: z.enum(TEXT_POSITIONS).describe('Where the text sits, as in the reference.'),
  overlaySize: z
    .enum(TEXT_SIZES)
    .describe('As in the reference: small = an ordinary social caption, capitals under 3% of the frame height; medium = 3-5%; large = over 5%.'),
});

/**
 * What Claude returns per shot. No nested alternative specs: a list of whole
 * ShotSpecs inside every shot (plus a list of extra scenes) made the
 * structured-output grammar too large for the API to compile — and for a copy
 * of the reference they were almost always empty. A problem is said in words
 * (advice) instead.
 */
export const PlannedShotModel = ShotSpec.extend({
  sameSetAs: z
    .number()
    .int()
    .nullable()
    .describe(
      'replicate/ai: the refIndex of an EARLIER shot filmed in the same place (same background, surface, props and light), so the two are drawn as one set; null when this is the first shot in its place.',
    ),
  cameraPrompt: z
    .string()
    .describe('replicate: the camera move alone, with its measured amount and timing ("A slow, steady push-in, about 12% closer over the shot."), or "Static camera.". Empty otherwise.'),
  productChanges: z
    .boolean()
    .describe(
      'replicate: true when the PRODUCT ends the shot in another state or showing another side than it starts: turned, flipped, opened, closed, unwrapped, taken out, put together, a part added or removed, filled, switched on — by itself or by a hand. False when a hand only touches, strokes or points at it, and when only the camera moves.',
    ),
  stateStart: z
    .string()
    .describe('replicate with productChanges: one sentence, the state or side of OUR product in the FIRST frame ("Its lights are off, every window dark."). Empty otherwise.'),
  stateEnd: z
    .string()
    .describe('replicate with productChanges: one sentence, its state or side in the LAST frame ("Its lights are on: every window glows warm amber."). Empty otherwise.'),
  refIndex: z.number().int().describe('The reference shot this rebuilds.'),
  note: z.string().describe('One line on how this maps to the reference.'),
  advice: z
    .string()
    .describe('Empty, unless this shot cannot be copied as it is with our photos or product: then what to do about it.'),
  must: MustModel,
});

export const ClonePlanModel = z.object({
  photos: z.array(
    z.object({
      index: z.number().int(),
      view: z.enum(PRODUCT_VIEWS),
      description: z.string().describe('What the photo shows, including the distinctive details visible in it.'),
    }),
  ),
  product: z
    .string()
    .describe('OUR product described precisely from the photos: colours, lettering, numbers, patches, trims, logos.'),
  checklist: z
    .array(
      z.object({
        need: z.string().describe('A photo the image model needs, e.g. "Left sleeve patch, close, straight on".'),
        forShots: z.array(z.number().int()).describe('Reference shots that show this part.'),
        photoIndex: z.number().int().nullable().describe('Which of OUR photos covers it; null if none does.'),
        tip: z
          .string()
          .describe('If missing: how to shoot it (angle, distance, light). If our product has no such part, what stands in for it.'),
      }),
    )
    .describe('One entry per part of the product the reference shows.'),
  character: z
    .string()
    .nullable()
    .describe('ai shots only: one fixed description of the person; null if there are none.'),
  shots: z.array(PlannedShotModel),
});
export type ClonePlanModel = z.infer<typeof ClonePlanModel>;

export type ShotSpecT = z.infer<typeof ShotSpec>;
/** An alternative way to build a shot (plans from before shots were copied). */
export type ShotSuggestion = ShotSpecT & { label: string; reason: string };
/** As stored: the camera is joined into motionPrompt ("… Camera: …"), so an edit or a rewrite keeps one text. */
export type PlannedShot = Omit<z.infer<typeof PlannedShotModel>, 'sameSetAs' | 'cameraPrompt' | 'productChanges' | 'stateStart' | 'stateEnd'> & {
  sameSetAs?: number | null;
  productChanges?: boolean;
  /** What our product looks like in the first and in the last frame, when it changes in the shot; swap itself goes to both. */
  stateStart?: string;
  stateEnd?: string;
  suggestions: ShotSuggestion[];
};
/**
 * The plan as stored: Claude's, plus the parts the page and the run builder
 * still read — suggestions and extra scenes, empty on new plans.
 */
export type ClonePlan = Omit<ClonePlanModel, 'shots'> & {
  shots: PlannedShot[];
  extraScenes: (ShotSuggestion & { afterRefIndex: number })[];
};

export interface SocialPhoto {
  url: string;
  view?: (typeof PRODUCT_VIEWS)[number];
  description?: string;
}
