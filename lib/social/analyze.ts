import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import sharp from 'sharp';
import { localPath, readAsDataUri } from '../storage';
import { run as ffmpeg } from '../render/ffmpeg';
import {
  ClonePlanModel,
  MustModel,
  ReferenceAnalysis,
  type ClonePlan,
  type SocialPhoto,
} from './schema';
import type { DetectedShot } from './video';
import { planSheets, shotSheets } from './shotSheets';
import { PLAN_PITFALLS } from './veoRisks';
import { PARTS_TO_NAME } from './productParts';
import { joinMotion } from './motionText';
import { pullsOut } from './cameraPath';
import { measuredFor } from './measured';
import { factsBlock } from '../products/facts';
import { claudeCodeStructured, viaClaudeCode } from '../claudeCode/structured';
import { countImages, logClaudeCall } from '../claudeCode/callLog';
import { anthropicClient, claudeModel, refusalFallback } from '../anthropic';

/**
 * The two Claude calls behind Social.
 *
 *   analyzeReference  first and last frames of each reference shot -> what each
 *                     shot is, what moves in it, which parts of the product it
 *                     shows, where its text sits.
 *   planClone         that analysis + OUR product photos -> the same video for
 *                     our product: per shot, what in the frame becomes what of
 *                     ours and which of our photos the image model gets; and the
 *                     checklist of photos still missing.
 *
 * Both see images, so both run on the full model with adaptive thinking, and
 * both are streamed (finalMessage) for the same timeout reason as the planner.
 */


/**
 * The quality checks (frames, clips, whole-run rounds, static ads): the
 * video model (Settings › General) unless QC_MODEL in the environment names
 * another. Effort stays explicit at high (Opus 5.5's own default is medium).
 */
export function qcModel(): string {
  return process.env.QC_MODEL?.trim() || claudeModel();
}

function client(): Anthropic {
  return anthropicClient();
}

export const isMock = () => (process.env.PLANNER ?? '') === 'mock';

export async function imageBlock(url: string): Promise<Anthropic.ImageBlockParam> {
  // ChatGPT-direct frames are ~3.5 MB PNGs: eight of them broke the 32 MB
  // request limit (saving a template). Claude sees at most ~1568 px anyway.
  const file = localPath(url);
  if (file && ((await stat(file).catch(() => null))?.size ?? 0) > 1_500_000) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'img-block-'));
    try {
      const to = path.join(dir, 'i.jpg');
      await ffmpeg(['-i', file, '-vf', "scale='min(1568,iw)':-2:flags=lanczos", '-frames:v', '1', '-q:v', '2', to]);
      return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: (await readFile(to)).toString('base64') } };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  const uri = await readAsDataUri(url);
  if (!uri) throw new Error(`cannot read image ${url}`);
  const [, mime, data] = /^data:([^;]+);base64,([\s\S]*)$/.exec(uri)!;
  return {
    type: 'image',
    source: { type: 'base64', media_type: mime as 'image/jpeg' | 'image/png' | 'image/webp', data },
  };
}

/**
 * Longest side Claude sees of a picture sent whole: Opus 5.5 reads up to 2576 px, and
 * imageBlock shrinks a file over 1.5 MB to 1568 px first.
 */
const SEEN_WHOLE = Number(process.env.QC_SEEN_WHOLE_PX ?? 2576);

/**
 * Whether zoomed quarters of a photo show Claude pixels the whole photo does not: only
 * when the photo is bigger than Claude sees it. Our catalogue photos are 800 px at the
 * median, 2000 at most; for them the quarters were the same pixels blown up, and the
 * frame check found as many or more lettering faults without them (2026-12-06, 18 shots
 * × 2 runs: 13/20 without, 10/20 with, 39% fewer input tokens).
 */
export async function quartersAddDetail(url: string): Promise<boolean> {
  const file = localPath(url);
  if (!file) return false;
  try {
    const [{ width = 0, height = 0 }, info] = await Promise.all([sharp(file).metadata(), stat(file)]);
    const side = Math.max(width, height);
    const seen = info.size > 1_500_000 ? Math.min(1568, SEEN_WHOLE) : SEEN_WHOLE;
    return side > seen;
  } catch {
    return false;
  }
}

/**
 * A product photo cut into four overlapping zoomed quarters, so the frame
 * check can read lettering a catalogue shot shows at a hundred pixels.
 */
export async function photoQuarters(url: string): Promise<Anthropic.ImageBlockParam[]> {
  const file = localPath(url);
  if (!file) return [];
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qc-quarters-'));
  try {
    const out: Anthropic.ImageBlockParam[] = [];
    for (const [x, y] of [[0, 0], [0.45, 0], [0, 0.45], [0.45, 0.45]]) {
      const to = path.join(dir, `q${x}${y}.jpg`);
      await ffmpeg(['-i', file, '-vf', `crop=iw*0.55:ih*0.55:iw*${x}:ih*${y},scale=1024:-2:flags=lanczos`, '-frames:v', '1', '-q:v', '3', to]);
      out.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: (await readFile(to)).toString('base64') } });
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** A shot's first and last frames; the middle still on projects analysed before both were kept. */
async function shotFrames(s: DetectedShot): Promise<Anthropic.Beta.BetaContentBlockParam[]> {
  if (s.firstFrameUrl && s.lastFrameUrl) {
    return [
      { type: 'text', text: 'First frame:' },
      await imageBlock(s.firstFrameUrl),
      { type: 'text', text: 'Last frame:' },
      await imageBlock(s.lastFrameUrl),
    ];
  }
  return [await imageBlock(s.keyframeUrl)];
}

/**
 * The nearest allowed value for one the model invented: the same words in
 * another spelling ("Product-Detail"), else the option sharing the most words
 * with it ("product_closeup" → product_detail), else the first option.
 */
function nearestOption(value: unknown, options: readonly string[]): string {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const v = norm(String(value ?? ''));
  const exact = options.find((o) => norm(o) === v);
  if (exact) return exact;
  const words = new Set(v.split('_').filter(Boolean));
  let best = options[0];
  let score = 0;
  for (const o of options) {
    const s = norm(o)
      .split('_')
      .filter((w) => words.has(w) || [...words].some((x) => x.startsWith(w) || w.startsWith(x))).length;
    if (s > score) [best, score] = [o, s];
  }
  return best;
}

/**
 * zodOutputFormat, but a value outside an enum is moved to the nearest
 * allowed one instead of failing the whole analysis.
 *
 * Structured output keeps the primary model to the schema; a server-side
 * fallback model may not — one answered a shot "kind" outside the five
 * allowed, and minutes of analysis were thrown away over one word. Anything
 * else that does not fit (a missing field, a wrong type) still fails.
 */
function lenientFormat(schema: Parameters<typeof zodOutputFormat>[0]) {
  const strict = zodOutputFormat(schema);
  return {
    ...strict,
    parse: (content: string) => {
      let data: unknown;
      try {
        data = JSON.parse(content);
      } catch {
        return strict.parse(content); // its own message for broken JSON
      }
      for (let pass = 0; pass < 50; pass++) {
        const result = schema.safeParse(data);
        if (result.success) return result.data;
        const fixable = result.error.issues.filter(
          (i): i is typeof i & { values: unknown[] } => i.code === 'invalid_value' && Array.isArray((i as { values?: unknown }).values),
        );
        if (!fixable.length || fixable.length < result.error.issues.length) break;
        for (const issue of fixable) {
          const parent = issue.path.slice(0, -1).reduce<unknown>((o, k) => (o as Record<PropertyKey, unknown>)?.[k as PropertyKey], data);
          const key = issue.path[issue.path.length - 1] as PropertyKey;
          if (!parent || typeof parent !== 'object') continue;
          const was = (parent as Record<PropertyKey, unknown>)[key];
          const now = nearestOption(was, issue.values.map(String));
          console.warn(`[social] ${issue.path.join('.')}: "${String(was)}" is not an option; using "${now}"`);
          (parent as Record<PropertyKey, unknown>)[key] = now;
        }
      }
      return strict.parse(content); // the strict parser's message for what is left
    },
  };
}

type Effort = 'low' | 'medium' | 'high';

/**
 * How hard each task thinks (the call log names them too: lib/claudeCode/callLog.ts).
 * Reading a reference or planning a clone sets up the whole run: high. A check
 * compares pictures against a list of rules and a fix rewrites a prompt: medium.
 * Copy, ideas and short reads: low. A task not listed thinks high.
 */
const EFFORT: Record<string, Effort> = {
  analyze: 'high',
  'plan-clone': 'high',
  'adapt-template': 'high',
  'static-spec': 'high',
  lessons: 'high',
  'qc-clip': 'medium',
  'qc-frame': 'medium',
  'qc-ad-frame': 'medium',
  'qc-frames-round': 'medium',
  'qc-clips-round': 'medium',
  'static-qc': 'medium',
  'static-fix-spec': 'medium',
  'static-fix-layout': 'medium',
  'fix-frame': 'medium',
  'fix-motion': 'medium',
  'motion-risk': 'medium',
  views: 'medium',
  framing: 'medium',
  'framing-check': 'medium',
  'template-source': 'medium',
  'template-fit': 'medium',
  'scene-check': 'medium',
  'still-check': 'low',
  'pull-out-start': 'low',
  talent: 'low',
  'trend-look': 'low',
  variants: 'low',
  headlines: 'low',
  copy: 'low',
  'voice-adapt': 'low',
};

/**
 * One structured call. Server-side fallbacks are on: if the primary model
 * declines (a safety classifier false positive on a fashion photo, say), the
 * API retries on a fallback model inside the same request instead of the whole
 * analysis coming back empty.
 */
export async function structured<T>(args: {
  system: string;
  content: Anthropic.Beta.BetaContentBlockParam[];
  format: Parameters<typeof zodOutputFormat>[0];
  /** The video model when not given; qcModel() for the checks. */
  model?: string;
  /** What the call is for: sets its effort (EFFORT) and names it in the call log. */
  task: string;
  /** The content split for the plan's fork cache (lib/claudeCode/forkCache.ts): what many calls share, and this call's own. */
  fork?: { shared: Anthropic.Beta.BetaContentBlockParam[]; own: Anthropic.Beta.BetaContentBlockParam[] };
}): Promise<T> {
  const model = args.model ?? claudeModel();
  const effort = EFFORT[args.task] ?? 'high';
  if (await viaClaudeCode()) {
    const { parsed } = await claudeCodeStructured<T>({
      task: args.task,
      effort,
      model,
      system: args.system,
      content: args.content,
      fork: args.fork,
      format: lenientFormat(args.format) as { schema: Record<string, unknown>; parse: (c: string) => T },
    });
    return parsed;
  }
  const started = Date.now();
  const logged = { at: started, task: args.task, via: 'api' as const, model, effort, slot: null, images: countImages(args.content) };
  const response = await client()
    .beta.messages.stream({
      model,
      max_tokens: 32000,
      ...refusalFallback(model),
      thinking: { type: 'adaptive' },
      output_config: { effort, format: lenientFormat(args.format) },
      system: args.system,
      messages: [{ role: 'user', content: args.content }],
    })
    .finalMessage()
    .catch((err: unknown) => {
      const error = (err instanceof Error ? err.message : String(err)).slice(0, 200);
      void logClaudeCall({ ...logged, ms: Date.now() - started, ok: false, error, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      throw err;
    });
  void logClaudeCall({
    ...logged,
    ms: Date.now() - started,
    ok: response.stop_reason !== 'refusal',
    input: response.usage.input_tokens,
    output: response.usage.output_tokens,
    cacheRead: response.usage.cache_read_input_tokens ?? 0,
    cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
  });
  if (response.stop_reason === 'refusal') {
    throw new Error('The model declined to analyse this content.');
  }
  const parsed = (response as unknown as { parsed_output?: T }).parsed_output;
  if (!parsed) throw new Error('The analysis came back without a parseable result.');
  return parsed;
}

// ── 1. The reference video ───────────────────────────────────────────────────

const ANALYZE_SYSTEM = `
You break short-form social video ads down shot by shot, so that each shot can
be reproduced exactly with a different product. You receive the first and last
frame of every shot, with its timing, then the shot itself as small frames in
order: THROUGH THE SHOT, and for a shot with a fast move also FAST PART, for one
that starts with a move also OPENING.

BEATS. Read each shot's movement from those small frames, tile by tile, before
you write action and beats: what starts and stops inside the shot does not show
in the first and last frame (a hand that goes up to a cap and down again, a
garment that turns away and comes back, a thumb that strokes a patch and
returns, a hand that lets go and leaves). For every beat: what moves, from
where, which way (sides as the viewer sees them), over what, to where, and
when. Count turns and strokes; say when it holds still. Write only what the
tiles show: motion blur and tile size are not movement, and a steady single
move is one beat. OPENING shows the first half second closely: compare its first
tile with its last. A product that comes in turned, tilted, swinging or off its
place and then settles is its own first beat, even when it takes a third of a
second, and settledS says when it is in place: from then on it only holds (a
fade, a flash, a hand-held shake or a person's gesture has no settledS). The large first and last frames stay the source for detail,
lettering and framing.

For each shot describe what is actually in the frames — framing, subject, set,
hands, props — and what moves through the shot (the
product turning, a hand moving in, the camera drifting). Judge the AMOUNT of
motion soberly, over the whole shot: when all its frames are nearly the same,
the shot is still or subtle, and its action says so. Each shot may come with a
MEASURED camera line, read from every frame of the shot (no AI): a slow push-in
or a small pan barely changes the first and last frames but is a real camera
move the clip must copy. Treat it as strong evidence, not a verdict: when it
measures a move and the frames agree (the whole set, background included,
grows or slides), name that move (subtle or slow if it is small) in cameraMove
and set cameraStill false. It can be fooled by a big moving subject (a hand
filling the frame, a product turning) or animated graphics (a logo end card):
when the frames show the set itself does not move, keep the camera still. When
it measures static, judge from the frames; hand-held drift that goes back and forth is still. A shot may also
come with a MEASURED cut line: the frame after the cut matched as a closer part
of the frame before, a wider view of it, or the same framing (a jump cut) —
the same set, person and light; say so in the shot's description. List every part of the product the shot
shows (front, back lettering, a sleeve patch close-up, cuff trim, collar...).
Copy any overlaid on-screen text verbatim, emoji and accents included, and
measure it: where the line's centre sits and how tall a capital letter is, as
fractions of the frame height. Return exactly one entry per shot, using the
indexes given.
`.trim();

/** `file` is the reference video: each shot's inside is read from it (lib/social/shotSheets.ts). */
export async function analyzeReference(shots: DetectedShot[], file: string): Promise<ReferenceAnalysis> {
  if (isMock()) return mockAnalysis(shots);
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  const looks = await planSheets(file, shots);
  for (const [i, s] of shots.entries()) {
    content.push({
      type: 'text',
      text: `Shot ${s.index}: ${s.startS.toFixed(2)}s–${s.endS.toFixed(2)}s (${(s.endS - s.startS).toFixed(2)}s)${s.camera ? `
MEASURED camera: ${s.camera.description}` : ''}${s.framingIn && s.framingIn.kind !== 'new' ? `
MEASURED cut from shot ${s.index - 1}: ${s.framingIn.description}` : ''}`,
    });
    content.push(...(await shotFrames(s)), ...(await shotSheets(file, s, looks[i])));
  }
  content.push({ type: 'text', text: 'Analyse the video shot by shot.' });
  const result = await structured<ReferenceAnalysis>({ task: 'analyze', system: ANALYZE_SYSTEM, content, format: ReferenceAnalysis });
  // The measured camera is a hint in the prompt only; the analysis decides. An automatic
  // override was tried: on 7 real videos 2 of its 3 overrides were wrong (a big moving hand,
  // an animated logo end card), 2026-12-01.
  // settledS only where the measurement saw a move at the start: a whip into the shot was read as one.
  const opens = (i: number) => Boolean(looks[i]?.opening || looks[i]?.fast?.fromS === 0);
  return {
    ...result,
    shots: shots.map((s, i) => {
      const read = result.shots.find((r) => r.index === s.index) ?? mockShot(s.index);
      return opens(i) ? read : { ...read, settledS: null };
    }),
  };
}

// ── 2. The same video, for our product ───────────────────────────────────────

/**
 * The shot's contract, written with the plan and graded item by item by the frame and
 * clip checks (lib/social/clipQc.ts mustFor). Shared by the clone plan and the template adapt.
 */
const MUST_GUIDE = `   - must: 3-6 statements a checker can verify by looking at this shot's
     frames and clip, agreed now so every check grades the same things. Pick
     what this shot is most likely to get wrong and what a viewer would see:
       product  every name, number, logo or patch the shot shows, spelled out,
                with its side and colour ("back reads 'DÍAZ' over '2' in navy
                with no outline"); a part that must be there (short sleeves,
                collar); none of the reference product's text or design
       talent   when a face shows, exactly: "the person is our talent from
                the talent portrait, not the reference's" — our person is
                chosen after this plan, so never describe hair, face, age or
                looks (written from the reference, they were wrong every time)
       motion   the moves in the reference's order and amount, from the beats
                when given ("one quick turn front to back, no second turn"; "the
                hand goes up to the cap, then down"), the camera, the hands
                ("no hand enters")
       ending   where it lands ("holds on the back for the last second")
     Concrete, one fact each, nothing the reference does not do. product is
     the product alone: the set, backdrop and the person's other clothes are
     not items (product and talent items that fail are remade). Empty for
     text cards.
${PARTS_TO_NAME}`;

const PLAN_SYSTEM = `
You turn a reference social video ad into the SAME video for a different
product: identical shots, framing, set, hands, props, lighting, motion and
timing, with only the product changed.

FABRIC AND CUT are the product's, never the reference's. Describe our
product's fabric as its photos show it (smooth matte polyester, a sheen,
mesh with visible holes, piqué…) and its cut (body length against width, how
long the sleeves are and where they end, collar, placket, hem shape). Do not
write "mesh", "perforated" or a texture you see on the reference product: a
smooth white jersey was drawn as perforated mesh in every shot because the plan
said "white mesh". A jersey's proportions follow its photo — a long slim body
was drawn short and boxy when the words did not say it. You see the reference shots (first and
last frame) with their analysis, and OUR product photos, numbered from 0.

How each shot is made: an image model draws the shot's first frame from
your framePrompt, with the two of our photos you pick for the shot
(photoIndex, then detailPhotoIndex) attached as references for the product.
It never sees the reference video, so the scene — camera, set, light, hands —
must be entirely in the words; the photos carry the product's exact look. A
video model then animates that frame from your motionPrompt, for about the
shot's own length. (A second route redraws the reference frame itself with
our photos, following swap; write swap too.)

PRODUCT FACTS, when given, are the user's own word on our product: they win over
what you would guess from the photos, and hold in product, swap, framePrompt,
motionPrompt and must. Use in a shot only the facts that show in it (how it is
made, what it does not have, how it opens or moves, what it must not do);
prices, delivery and selling points never go into a prompt.

1. photos: say which view each of our photos is and describe its distinctive
   details precisely (colours, lettering, numbers, patches, trims, logos).
2. product: one paragraph describing our product precisely — every prompt uses it.
3. checklist: one entry per part of the product the reference shows (front,
   back lettering, each patch, cuff trim, collar, tags...). Say which shots
   show it and which of our photos covers it. When none does, say how to shoot
   it: angle, distance, light, plain background, sharp focus. When our product
   has no such part (no sleeve patch, say), name what stands in for it.
4. shots, one per reference shot, in order:
   - method "replicate" for every shot that shows the product; "text" only for
     a frame that is mostly words with no product. Do not use "photo" or "ai".
   - photoIndex: our photo that best shows what the shot shows — the image
     model copies the product from it, so pick the view the shot shows.
     detailPhotoIndex: a second photo for a detail the shot shows close (a
     patch, the back lettering); null if none.
   - swap: precisely what in the reference frame becomes what of ours ("the
     cream Dodgers jersey becomes our jersey: ...; the sugar-skull sleeve patch
     becomes our ... patch"). Only what changes — everything else is kept
     automatically. You may name the reference brand as the thing to replace;
     nothing of it may remain.
     A patch or lettering is replaced by what OUR product has AT THAT PLACE,
     never by the one that seems its counterpart or that no shot shows yet.
     Find the place first: which side of the collar opening it is on, and
     where the sleeve and the number are in the picture (collar at the upper
     left and sleeve at the right = the viewer's right chest). Then read what
     our photo shows on that same side. Two shots of two reference patches may
     both become the same patch of ours, or change sides. swap, framePrompt,
     motionPrompt and must all name that one patch, and its lettering only.
   - framePrompt: the picture prompt for the shot's FIRST frame, complete on its
     own, 90-160 words: the shot type and lens feel, the camera angle and how
     the product is framed and cropped (where it sits in the frame, how much
     of it shows), the set and background, the light and colour, the props,
     and the hands (whose, where, doing what) exactly as in the reference's
     first frame — then OUR product in that place: say it is the product in
     the reference photos, and still name its key details (colours, every
     lettering and number spelled out in quotes, patches, trims, logos and
     where each sits) so the right side and parts show. Photorealistic, in
     the FORMAT given (vertical 9:16 unless stated). End with: no on-screen text, captions or watermarks.
     Never mention the reference brand, its team, names or numbers.
   - useEndFrame: true when the last frame shows something the first does not
     (the product turns to another side, a hand enters or leaves, the scene
     changes); false when it barely moves AND when only the camera moves
     (a push-in, zoom or pan on the same view: say that move in cameraPrompt —
     a separately drawn end frame there makes the video model jump-cut to it).
     One camera move is true: a pull-out that ends on parts of the product or
     set the first frame does not show — unseen, the video model makes them up.
     Its stateEnd then names the whole product as our photos show it.
   - motionPrompt: for the video model, which starts from that first frame and
     already sees it: describe ONLY what moves in the scene, in order and in time across
     the shot ("over the first second… then…"), exactly as in the reference
     and NO MORE: match its motionAmount — for a still or subtle shot, say
     that almost nothing moves and name the one small movement. Say where the
     movement ends (e.g. the jersey settles showing its back: cream 'ALTUVE'
     over '27'), so a view the first frame does not show is drawn right.
     Nothing about the camera here. When only the camera moves, or nothing
     does, write exactly "Nothing moves.". At most five sentences. Nobody talks.
     Leave out a zoom-blur, whip or flash at the shot's first or last moment,
     and a fade to black at the end of the video: the edit adds the reference's
     transition at the cut, and its fade. End the motion on
     the clear picture of the last frame.
     The shot's beats, when the analysis has them, are what happens inside it,
     read from every part of the shot: follow all of them, in order, with where
     each move starts, which way it goes and where it stops — the first and last
     frame alone hide a move that comes back. One is left out: where settledS is
     set, the first frame you see is taken after the product settled, so our
     shot starts in place — framePrompt, motionPrompt and must describe it from
     there, and never ask it to swing, turn or settle (a video model asked for
     a small turn of a hanging garment spins it edge-on, whatever the words). Give time as parts of the shot
     ("in the first third", "then", "for the last quarter"), since the video
     model's clip is longer than the shot. Where a hand or product could easily
     take another way, add ONE short sentence that rules it out ("one stroke
     only, never back down"); none for a camera move or a still shot, and never
     one about lettering.
   - cameraPrompt: the camera move alone, with its amount and timing. Never a move the
     reference does not have; when its camera is still, "Static camera.". The app may make
     this move itself in the edit, so no hand or product in it.
   - productChanges: whether the product itself ends the shot turned, flipped, opened,
     unwrapped, assembled, filled or switched on, whoever does it. The end frame is shown to the video
     model for these shots, so it knows the side or state it has to land on.
   - stateStart, stateEnd: for those shots, our product's state or side in the first frame
     and in the last, one sentence each. swap is used to draw BOTH frames: it never says a
     state that holds in one of them only ("unlit at first" in it drew the last frame unlit too).
   - sameSetAs: when this shot is filmed in the same place as an EARLIER shot
     (same background, surface, props and light — closer or from another
     angle counts), that shot's refIndex; null when it is the first shot in
     its place. Each frame is drawn separately, so without this two shots on
     one table come back on two different tables. Write the set the same way
     in both framePrompts. A MEASURED cut line (no AI: the frame after the cut
     matched as a part of the frame before, or the same framing) is strong
     evidence the two shots share the set, person and light: unless the frames
     plainly show another place, set sameSetAs and draw the same person,
     clothes and light, closer or wider as measured.
   - hasPerson: true only when a face is visible.
   - overlayText: the reference's on-screen text rewritten for our product with
     the same structure and length ("Dodgers Día de los Muertos Jersey" ->
     "<our team> Día de los Muertos Jersey"), keeping every accent and the
     spelling of words carried over; empty when the shot has none. Text that
     changes within the shot ("A → B") keeps its "→" at the same change, as many
     parts as the reference has. No emoji
     (they cannot be rendered). overlayPosition and overlaySize as in the
     reference.
   - advice: empty, unless the shot cannot be copied as it is with our photos
     or product; then say what to do about it (which photo to take, or what
     stands in for a part our product does not have).
${MUST_GUIDE}

MEASURED, when a shot has it, is read by code from every frame of the reference:
how far the camera moves, when the product is in place, a fade at the end. Use
its amounts and times in cameraPrompt and motionPrompt instead of guessing from two frames, and
never write a bigger or smaller move than it gives. Where the analysis says the
camera is still (cameraStill), it is: a big moving subject can fool the numbers.

${PLAN_PITFALLS}
`.trim();

export async function planClone(args: {
  analysis: ReferenceAnalysis;
  shots: DetectedShot[];
  photos: SocialPhoto[];
  productName: string;
  brief?: string | null;
  /** What the user stated about the product (social_projects.product_facts). */
  facts?: string | null;
  /** Our video's format: the frames are drawn in it (a 1:1 or 16:9 clone told "vertical" got conflicting framing). */
  aspectRatio?: string;
}): Promise<ClonePlan> {
  if (isMock()) return mockPlan(args);
  const format = args.aspectRatio === '1:1' ? 'square 1:1' : args.aspectRatio === '16:9' ? 'horizontal 16:9' : 'vertical 9:16';
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    {
      type: 'text',
      text: `PRODUCT: ${args.productName}\n${args.brief ? `BRIEF: ${args.brief}\n` : ''}FORMAT: ${format} — every framePrompt describes a ${format} frame.\n${factsBlock(args.facts)}`,
    },
    { type: 'text', text: 'OUR PRODUCT PHOTOS:' },
  ];
  for (const [i, p] of args.photos.entries()) {
    content.push({ type: 'text', text: `Photo ${i}` });
    content.push(await imageBlock(p.url));
  }
  content.push({
    type: 'text',
    text: `REFERENCE VIDEO ANALYSIS:\n${JSON.stringify({ ...args.analysis, shots: undefined })}\n\nREFERENCE SHOTS:`,
  });
  for (const s of args.shots) {
    const a = args.analysis.shots.find((x) => x.index === s.index);
    content.push({
      type: 'text',
      text: `Shot ${s.index} (${(s.endS - s.startS).toFixed(2)}s): ${JSON.stringify(a ?? {})}${s.framingIn && s.framingIn.kind !== 'new' ? `
MEASURED cut from shot ${s.index - 1}: ${s.framingIn.description}` : ''}${measuredFor(s, a)}`,
    });
    content.push(...(await shotFrames(s)));
  }
  content.push({ type: 'text', text: 'Plan the same video for our product: one entry per reference shot, in order.' });
  const plan = await structured<ClonePlanModel>({ task: 'plan-clone', system: PLAN_SYSTEM, content, format: ClonePlanModel });
  return normalisePlan(plan, args.shots, args.photos.length);
}

/** Structured output guarantees shape, not sense: fix what the pipeline relies on. */
export function normalisePlan(
  plan: Omit<ClonePlanModel, 'shots'> & { shots: (Omit<ClonePlanModel['shots'][number], 'sameSetAs' | 'cameraPrompt' | 'productChanges' | 'stateStart' | 'stateEnd'> & { sameSetAs?: number | null; cameraPrompt?: string; productChanges?: boolean; stateStart?: string; stateEnd?: string })[] },
  shots: DetectedShot[],
  photoCount: number,
): ClonePlan {
  const validPhoto = (i: number | null) => (i !== null && i >= 0 && i < photoCount ? i : null);
  const byRef = new Map(plan.shots.map((s) => [s.refIndex, s]));
  return {
    ...plan,
    extraScenes: [],
    checklist: plan.checklist.map((c) => ({ ...c, photoIndex: validPhoto(c.photoIndex) })),
    shots: shots.map((ref) => {
      const { cameraPrompt, ...s }: (typeof plan.shots)[number] = byRef.get(ref.index) ?? {
        ...mockSpec(ref.index, photoCount),
        refIndex: ref.index,
        note: 'Not planned by the model; defaulted.',
        advice: '',
        must: [],
      };
      const photoIndex = validPhoto(s.photoIndex);
      const detailPhotoIndex = validPhoto(s.detailPhotoIndex);
      // A photo shot with no usable photo cannot be built; nor can a copy with
      // no photo of our product to put in it.
      const method =
        (s.method === 'photo' || s.method === 'replicate') && photoIndex === null ? 'ai' : s.method;
      return {
        ...s,
        suggestions: [],
        motionPrompt: joinMotion(s.motionPrompt, cameraPrompt),
        refIndex: ref.index,
        method,
        // Known from the measurement, not left to the words (cameraPath.ts pullsOut).
        useEndFrame: s.useEndFrame || (method === 'replicate' && Boolean(ref.lastFrameUrl) && pullsOut(ref.camera)),
        photoIndex,
        detailPhotoIndex: detailPhotoIndex === photoIndex ? null : detailPhotoIndex,
        // Only an earlier shot can lend its set: its frame must exist first.
        sameSetAs: s.sameSetAs != null && s.sameSetAs < ref.index && shots.some((x) => x.index === s.sameSetAs) ? s.sameSetAs : null,
      };
    }),
  };
}

// ── Mocks (PLANNER=mock) ─────────────────────────────────────────────────────

function mockShot(index: number): ReferenceAnalysis['shots'][number] {
  const kinds = ['product_detail', 'worn', 'product_full', 'text_card'] as const;
  const kind = kinds[index % kinds.length];
  return {
    index,
    kind,
    subject: `mock subject for shot ${index}`,
    framing: kind === 'product_detail' ? 'close-up' : 'medium',
    cameraMove: 'push-in',
    action: 'A hand smooths the fabric.',
    beats: [],
    motionAmount: index === 2 ? 'moderate' : 'subtle',
    cameraStill: index !== 2,
    productDetails: kind === 'text_card' ? [] : ['front, full garment'],
    // Shot 0 carries a small caption near the top, as social reels do; the text
    // card a large one in the middle.
    onScreenText: kind === 'text_card' ? 'MOCK TEXT' : index === 0 ? 'Mock hook' : '',
    textPosition: kind === 'text_card' ? 'middle' : index === 0 ? 'top' : null,
    textSize: kind === 'text_card' ? 'large' : index === 0 ? 'small' : null,
    textY: kind === 'text_card' ? 0.5 : index === 0 ? 0.115 : null,
    textHeight: kind === 'text_card' ? 0.06 : index === 0 ? 0.021 : null,
    purpose: index === 0 ? 'hook' : 'detail',
    viewNeeded: kind === 'worn' ? 'worn' : kind === 'text_card' ? null : index % 2 ? 'back' : 'front',
  };
}

function mockAnalysis(shots: DetectedShot[]): ReferenceAnalysis {
  return {
    summary: 'Mock analysis of a product reel.',
    pacing: 'fast cuts',
    look: 'bright studio',
    musicMood: 'upbeat',
    shots: shots.map((s) => mockShot(s.index)),
  };
}

/** Shots 0 and 2 copy the reference, 1 is a photo move, 3 a text card — every path once. */
function mockSpec(i: number, photoCount: number) {
  const kind = i % 4;
  const method = (kind === 3 ? 'text' : kind === 1 ? 'photo' : 'replicate') as 'replicate' | 'photo' | 'ai' | 'text';
  return {
    method: photoCount || method === 'text' ? method : ('ai' as const),
    photoIndex: kind === 3 || !photoCount ? null : i % photoCount,
    detailPhotoIndex: kind === 0 && photoCount > 1 ? 1 : null,
    swap: kind === 0 || kind === 2 ? 'The reference garment becomes our garment.' : '',
    useEndFrame: kind === 2,
    photoMove: (['push-in', 'pan-left', 'pull-out'] as const)[i % 3],
    framePrompt: kind === 0 || kind === 2 ? 'Close-up photo of our mock jersey on a wooden table, hands at the right, warm light. No on-screen text.' : '',
    motionPrompt: kind === 0 || kind === 2 ? 'A hand smooths the fabric.' : '',
    hasPerson: false,
    overlayText: kind === 3 ? 'NEW DROP' : kind === 0 ? 'Our Jersey' : '',
    overlayPosition: (kind === 0 ? 'top' : 'middle') as 'top' | 'middle' | 'bottom',
    overlaySize: (kind === 0 ? 'small' : 'large') as 'small' | 'medium' | 'large',
  };
}

function mockPlan(args: { shots: DetectedShot[]; photos: SocialPhoto[] }): ClonePlan {
  const n = args.photos.length;
  const plan = normalisePlan(
    {
      photos: args.photos.map((_, index) => ({ index, view: index === 0 ? 'front' : 'detail', description: `mock photo ${index}` })),
      product: 'A mock jersey.',
      checklist: [
        { need: 'Front, full garment', forShots: [0], photoIndex: n > 0 ? 0 : null, tip: '' },
        { need: 'Back, name and number', forShots: [1], photoIndex: null, tip: 'Hang it, shoot the back straight on.' },
      ],
      character: null,
      shots: args.shots.map((s) => ({
        ...mockSpec(s.index, n),
        refIndex: s.index,
        note: 'mock mapping',
        advice: s.index === 1 ? 'mock: no back photo' : '',
        must: [],
      })),
    },
    args.shots,
    n,
  );
  // Claude no longer writes these; plans made before still carry them, so the
  // page and the run builder still handle them, and the mock exercises both.
  return {
    ...plan,
    shots: plan.shots.map((s) =>
      s.refIndex === 1
        ? { ...s, suggestions: [{ ...mockSpec(0, n), label: 'Copy the reference instead', reason: 'mock: no back photo' }] }
        : s,
    ),
    extraScenes: [{ ...mockSpec(2, n), label: 'Flat lay', reason: 'mock extra', afterRefIndex: 0 }],
  };
}

// ── 4. Templates: views out of a finished run, and adapted to a new product ──

const ViewsModel = z.object({
  shots: z.array(z.object({ index: z.number().int(), view: z.string(), endView: z.string().nullable() })),
});

const VIEWS_SYSTEM = `
Each shot of a finished video has the instruction an image model was given to
draw its frame, and the frame it drew. Write, for each shot, a SHORT
description (one or two sentences, at most ~60 words) of what of the product
that frame shows and must show: which side faces the camera (front / back /
a sleeve close-up / a detail), the graphics, numbers, names, patches visible in
it and on which side of the image they sit, and how the lettering is made
(stitched twill or heat-pressed) when the instruction says. Nothing about
camera, framing, set, lighting or hands — that comes from the reference frame.
Do the same for the end frame when a shot has one (endView), else null.
`.trim();

export async function viewsFromRun(shots: { index: number; instruction: string; endInstruction: string | null; frameUrl: string | null; endFrameUrl: string | null }[]): Promise<{ index: number; view: string; endView: string | null }[]> {
  if (isMock()) return shots.map((s) => ({ index: s.index, view: s.instruction.slice(0, 300), endView: s.endInstruction ? s.endInstruction.slice(0, 300) : null }));
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const s of shots) {
    content.push({ type: 'text', text: `Shot ${s.index}\nInstruction: ${s.instruction}${s.endInstruction ? `\nEnd-frame instruction: ${s.endInstruction}` : ''}` });
    if (s.frameUrl) content.push({ type: 'text', text: 'Frame drawn:' }, await imageBlock(s.frameUrl));
    if (s.endFrameUrl) content.push({ type: 'text', text: 'End frame drawn:' }, await imageBlock(s.endFrameUrl));
  }
  const out = await structured<z.infer<typeof ViewsModel>>({ task: 'views', system: VIEWS_SYSTEM, content, format: ViewsModel });
  return shots.map((s) => {
    const v = out.shots.find((x) => x.index === s.index);
    return { index: s.index, view: v?.view ?? s.instruction, endView: s.endInstruction ? (v?.endView ?? s.endInstruction) : null };
  });
}

export const AdaptedTemplate = z.object({
  product: z.string().describe('Our product as seen in the photos, in detail: type, colours, fabric, every graphic and where it sits, how lettering is made, trims, what it does NOT have.'),
  shots: z.array(
    z.object({
      index: z.number().int(),
      view: z.string(),
      endView: z.string().nullable(),
      motion: z.string(),
      overlayText: z.string().nullable(),
      photos: z.array(z.number().int()).describe('Indexes of the 1–2 NEW PRODUCT PHOTOS that show this shot\'s view (and endView) best, best first.'),
      must: MustModel,
      framing: z.string().nullable().describe('The framing rewritten for where the new product has this part, or null to keep the recipe framing.'),
      endFraming: z.string().nullable().describe('The same for the end frame, or null.'),
    }),
  ),
});
export type AdaptedTemplateT = z.infer<typeof AdaptedTemplate>;

const ADAPT_SYSTEM = `
You adapt a proven video recipe to a new product. The recipe was made and
approved for an EXAMPLE product. Each shot has:
  view     a short description of what of the product its frame shows
  endView  the same for its end frame, or null
  motion   how the video model animates it
  overlayText  its on-screen text, or null

Rewrite ONLY what describes the product: name, team or brand, colours, fabric,
numbers, names, lettering and how it is made (stitched twill vs heat-pressed),
patches and on which side or part they sit, trims, buttons or none, collar,
logos. Describe the NEW product exactly as its photos show it, and remove any
detail of the example product the new one does not have. Stated attributes, the
brief and PRODUCT FACTS win over what you would guess from the photos.

Names and numbers: say each one's font as the zoomed photos show it — plain
block, script, or an ornate special-edition font (decorative cut lines, inner
shading) — and its outline, for the front and the back separately (they can
differ). "34 outlined in red" let the image model draw a plain number where
the jersey's is ornate. Say "no outline" when there is none.

view / endView: keep them as short as they are (at most ~60 words), the same
side of the product (front / back / sleeve / detail) and the same convention
for sides ("at the LEFT side of the image"), re-derived from the new photos. A
close-up of a part the new product has elsewhere (a sleeve patch that is a
chest patch on the new product) describes that part where the new product has
it. Nothing about camera, framing, set or hands.

motion: keep EVERYTHING word for word — camera moves and amounts, timing,
speed, what the hands do and where, what must not happen — swapping only
product words. A "Camera:" part stays last, as it is.
Never write a person's name in motion — not the player's name on a jersey
("VALENZUELA"), not a team legend: the video model refuses prompts that name
prominent people. Say "the name and number on the back" instead.

overlayText: keep its wording, structure, language and emoji, swapping only
product, team or brand names. Null stays null.

lessons (when a shot has them): what earlier clones of this recipe shot got
wrong and what fixed it, and what their checks missed. Apply each "Avoid" in
the view / endView or motion you write — state from the start what it says
must be stated (the product's own sleeves where the reference shows a vest;
the lift finished by two-thirds and held still) — said for the NEW product as
its photos show it. Never take a colour, name, number or detail of another
product from a lesson. "Check" lines are for the checks; use them only where
the words can prevent the defect. Lessons are not returned.

framing / endFraming: the recipe's description of the reference frame's
composition, which the image model must keep. Return null (keep it) unless
the view you wrote moves to another part of the product than the framing
names — the recipe close-up of a sleeve patch, when the new product has its
patch on the chest. Then rewrite the framing for that part: the same camera
distance, angle, sizes and positions in percent, the same hands and
background, only the part of the product named and what lies around it
(chest instead of sleeve, collar instead of cuff band). Never leave the
example product's part in it: a framing that says "sleeve" with a view that
says "chest" made the image model draw the patch on the sleeve. The motion
must then touch the same part.

photos: the image model redraws each frame with the design copied from at
most two of the new product photos, and copies best from a photo of the same
side. Pick the 1–2 photos (indexes) that show most clearly what this shot's
view shows — the back photo for a back view, a close-up of the patch for a
patch close-up, the whole front for a whole-front shot (framing tells how much
of the product is in frame). A shot with an endView of another side gets one
photo of each side, the start side first. Best first; leave out photos of
other sides.

must: written for the NEW product (names and numbers as its photos show
them), from the shot's view, endView and motion and its lessons' "Check" lines.
${MUST_GUIDE}

Return one entry per recipe shot, same indexes, same order.
`.trim();

export async function adaptTemplate(args: {
  exampleProduct: string;
  /** framing: the recipe's composition; rewritten only when the view moves to another part (null = keep). */
  shots: { index: number; view: string; endView: string | null; motion: string; overlayText: string | null; framing?: string | null; endFraming?: string | null; lessons?: string | null }[];
  productName: string;
  brief?: string | null;
  attributes?: string | null;
  /** What the user stated about the product (social_projects.product_facts). */
  facts?: string | null;
  photos: string[];
}): Promise<AdaptedTemplateT> {
  // Without a usable answer, the first two photos, as before photos were picked per shot.
  const firstTwo = args.photos.slice(0, 2).map((_, i) => i);
  const unchanged = (s: (typeof args.shots)[number]) => ({
    index: s.index,
    view: s.view,
    endView: s.endView,
    motion: s.motion,
    overlayText: s.overlayText,
    photos: firstTwo,
    must: [] as { kind: 'product' | 'talent' | 'motion' | 'ending'; text: string }[],
    framing: null,
    endFraming: null,
  });
  if (isMock()) {
    return { product: `${args.productName}${args.brief ? ` — ${args.brief}` : ''}`, shots: args.shots.map(unchanged) };
  }
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    {
      type: 'text',
      text:
        `NEW PRODUCT: ${args.productName}\n` +
        (args.attributes ? `STATED ATTRIBUTES: ${args.attributes}\n` : '') +
        (args.brief ? `BRIEF: ${args.brief}\n` : '') +
        (args.facts?.trim() ? `${factsBlock(args.facts)}\n` : '') +
        'NEW PRODUCT PHOTOS:',
    },
  ];
  for (const [i, url] of args.photos.entries()) {
    content.push({ type: 'text', text: `Photo ${i}` });
    content.push(await imageBlock(url));
  }
  for (const [i, url] of args.photos.slice(0, 2).entries()) {
    const quarters = await photoQuarters(url).catch(() => []);
    if (quarters.length) content.push({ type: 'text', text: `Photo ${i} zoomed (quarters, for small lettering):` }, ...quarters);
  }
  content.push({ type: 'text', text: `EXAMPLE PRODUCT the recipe was written for:\n${args.exampleProduct}\n\nRECIPE:\n${JSON.stringify(args.shots, null, 1)}` });
  const out = await structured<AdaptedTemplateT>({ task: 'adapt-template', system: ADAPT_SYSTEM, content, format: AdaptedTemplate });
  return {
    product: out.product,
    shots: args.shots.map((s) => {
      const a = out.shots.find((x) => x.index === s.index);
      if (!a) return unchanged(s);
      const picked = [...new Set(a.photos ?? [])].filter((i) => i >= 0 && i < args.photos.length).slice(0, 2);
      return {
        ...a,
        index: s.index,
        endView: s.endView ? a.endView ?? s.endView : null,
        photos: picked.length ? picked : firstTwo,
        framing: s.framing ? a.framing?.trim() || null : null,
        endFraming: s.endFraming ? a.endFraming?.trim() || null : null,
      };
    }),
  };
}

const FramingModel = z.object({ shots: z.array(z.object({ index: z.number().int(), framing: z.string(), endFraming: z.string().nullable() })) });

const FRAMING_SYSTEM = `
For each reference frame, describe its composition in one or two plain
sentences an image model can follow to frame a new photo identically: how much
of the product is in frame and where it starts and ends (e.g. "the whole jersey
from the hanger hook just below the rail at the top to its curved hem near the
bottom edge, about 80% of the frame width"), where the hands and arms are, and
the camera angle. Use fractions or percentages of the frame. Nothing about the
product's design, colours or text. Same for an end frame when given, else null.
`.trim();

/** The composition of each template shot's reference frame (and end frame), in words. */
export async function framingOfFrames(shots: { index: number; frameUrl: string; endFrameUrl: string | null }[]): Promise<{ index: number; framing: string; endFraming: string | null }[]> {
  if (isMock()) return shots.map((s) => ({ index: s.index, framing: '', endFraming: s.endFrameUrl ? '' : null }));
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const s of shots) {
    content.push({ type: 'text', text: `Shot ${s.index} frame:` }, await imageBlock(s.frameUrl));
    if (s.endFrameUrl) content.push({ type: 'text', text: `Shot ${s.index} end frame:` }, await imageBlock(s.endFrameUrl));
  }
  const out = await structured<z.infer<typeof FramingModel>>({ task: 'framing', system: FRAMING_SYSTEM, content, format: FramingModel });
  return shots.map((s) => {
    const f = out.shots.find((x) => x.index === s.index);
    return { index: s.index, framing: f?.framing ?? '', endFraming: s.endFrameUrl ? (f?.endFraming ?? null) : null };
  });
}

const FramingCheck = z.object({
  sameFraming: z.boolean().describe('true when the product in the candidate has about the same size, position and crop as in the reference (within ~10% of the frame).'),
  note: z.string().describe('What differs, in a few words ("candidate is zoomed in: the hem and hanger are cut off").'),
});

/**
 * Is a drawn frame framed like the reference frame it copies? The image model
 * often zooms onto the product when asked to keep the framing; this is the
 * check that catches it (lib/social/replica.ts reframes and asks again).
 */
export async function framingMatches(referenceUrl: string, candidateUrl: string): Promise<{ ok: boolean; note: string }> {
  if (isMock()) return { ok: true, note: '' };
  const out = await structured<z.infer<typeof FramingCheck>>({
    task: 'framing-check',
    system:
      'Compare the composition of two photos of a product. Ignore the product\'s design, colours and text: judge only framing — how large the product is in the frame, where it sits, and which parts of it are visible (e.g. whether the whole garment down to its hem and its hanger are visible).',
    content: [{ type: 'text', text: 'Reference:' }, await imageBlock(referenceUrl), { type: 'text', text: 'Candidate:' }, await imageBlock(candidateUrl)],
    format: FramingCheck,
  });
  return { ok: out.sameFraming, note: out.note };
}
