import type { ShotType } from './types';

/**
 * The style library — the actual moat of this product.
 *
 * Two axes, exactly as the reference product exposes them:
 *   1. Character style — applies to every shot with a person in it.
 *      'off'  => an all-explainer ad, with no people in it at all
 *   2. Explainer style — applies to segments the planner classified as
 *      `explainer` (mechanism / anatomy / product cutaway).
 *      'off'  => explainer shots reuse the character style
 *      'auto' => the planner picks the explainer style that best fits the script
 *
 * A style is not owned by an axis. Most serve both, and the same claymation is
 * picked for the person and for the cutaway of what the product does to them.
 *
 * The library is skewed towards mechanism looks — felt, cut paper, clay, macro
 * science — because these ads sell supplements, and the middle of a supplement
 * ad is always an explanation of what happens inside the body.
 *
 * Each preset carries THREE prompt fragments, because image models and video
 * models want different things:
 *   framePrompt     — appended to the still-image prompt (look, lighting, lens)
 *   animationPrompt — appended to the image->video prompt (motion, camera)
 *   negative        — what to actively suppress
 *
 * Keep these fragments free of subject matter. The planner supplies the subject;
 * the preset supplies only the look. Mixing the two is what makes style
 * libraries rot.
 */
export interface StylePreset {
  id: string;
  name: string;
  /**
   * Which axes this style can be picked on. Most looks serve BOTH: a claymation
   * ad wants claymation people and claymation anatomy, and forcing a choice
   * between two disjoint libraries is what would stop that.
   *
   * A style in both axes still gets its own anchor image per axis, because the
   * picture that sells "Pixar Character" as a person is not the picture that
   * sells it as a cutaway organ.
   */
  groups: ShotType[];
  blurb: string;
  framePrompt: string;
  animationPrompt: string;
  negative: string;
  /** Some looks tolerate fast motion badly; the planner uses this to pick shots. */
  motionTolerance: 'low' | 'medium' | 'high';
  /**
   * How the camera behaves, enforced at the video model — not only written in
   * the prompt. Filled from STYLE_CAMERA below.
   */
  camera?: CameraMode;
}

/**
 * locked    the look depends on a still camera (flat cartoon planes, tripod
 *           realism, watercolour paper). Sent to the video model as
 *           camera_fixed, which holds far better than prompt wording: a written
 *           "no camera movement" was routinely ignored.
 * handheld  a person holding the phone: small drift, no deliberate move.
 * moving    the look IS a slow camera move (push, dolly, crane, turntable).
 */
export type CameraMode = 'locked' | 'handheld' | 'moving';

/**
 * One library, not two. Which axis a style appears on is a property OF the
 * style (`groups`), not of the array it happens to live in — otherwise a look
 * that works for both has to be written out twice and the two copies drift.
 */
export const STYLES: StylePreset[] = [
  {
    id: 'rubber-hose',
    name: 'Rubber-Hose Cartoon',
    groups: ['character'],
    blurb: '1930s bouncy cartoon, thick ink, limited palette.',
    framePrompt:
      'vintage 1930s rubber-hose animation cel, thick confident ink outlines of even weight, ' +
      // The two traits that actually make it rubber-hose rather than generic
      // mid-century cartoon, and the two the first anchor dropped. Named
      // literally, because "pie-cut eyes" alone is not understood.
      'pie-cut eyes drawn as solid black discs with a wedge slice missing, ' +
      'rubber-hose limbs that curve smoothly with no elbows or knees anywhere, ' +
      'white gloved hands, flat cream-and-ink limited palette with ' +
      'two muted accent colours, subtle aged paper grain and slight registration offset, ' +
      'hand-painted gouache backgrounds, soft vignette',
    animationPrompt:
      'squash-and-stretch motion, bouncy overlapping action on limbs, gentle held camera, ' +
      'no perspective changes, animation on twos',
    negative: 'photorealism, 3d render, gradients, lens flare, modern typography',
    motionTolerance: 'high',
  },
  {
    id: 'comic-print',
    name: 'Comic Print',
    groups: ['character'],
    blurb: 'Halftone newsprint comic, bold inks, screaming colour.',
    framePrompt:
      'silver-age comic book interior panel, bold black ink linework with heavy spot blacks, ' +
      'visible CMYK halftone dot screens and slight misregistration, newsprint paper texture, ' +
      'saturated primary palette, dramatic low-angle composition, hard rim light',
    animationPrompt:
      'minimal subject motion, slow parallax push on the panel, halftone dots stay locked to the plane, ' +
      'no morphing of ink lines',
    negative: 'soft focus, pastel palette, photographic skin texture, 3d shading',
    motionTolerance: 'low',
  },
  {
    id: 'cinematic-anime',
    name: 'Cinematic Anime',
    groups: ['character'],
    blurb: 'Film-grade anime: volumetric light, painted skies.',
    // "Cinematic", "high-budget" and "god rays" all read to the image model as
    // 3D-render cues: the first anchor came back as a Pixar-style CG frame,
    // indistinguishable from `pixar-character`. The 2D-ness has to be stated as
    // the medium, up front, and defended in the negative.
    framePrompt:
      'hand-drawn 2D anime film still, drawn on cels with visible ink line art, ' +
      'flat cel shading in two hard-edged tones per surface with no soft gradients on skin, ' +
      'detailed hand-painted background art, light shafts painted as flat translucent shapes, ' +
      'teal-and-amber grade, delicate rim lighting on hair, widescreen composition',
    animationPrompt:
      'slow deliberate camera drift, hair and fabric move with secondary motion, ' +
      'atmospheric dust catching the light, subject holds a calm pose',
    negative:
      '3d render, CGI, photorealistic, volumetric rendering, subsurface scattering, ' +
      'chibi proportions, flat lighting, western cartoon outlines, text overlays',
    motionTolerance: 'medium',
  },
  {
    id: 'sketch-2d3d',
    name: '2D/3D Sketch',
    groups: ['character'],
    blurb: 'Pencil construction lines over clean 3D forms.',
    framePrompt:
      'design-studio concept sketch, graphite construction lines and light blue underdrawing ' +
      'left visible over clean matte 3d forms, white seamless background, ' +
      'soft top-down studio light, minimal ochre accent, technical annotation marks',
    animationPrompt:
      'orthographic turntable feel, slow controlled rotation, sketch lines stay crisp and do not smear',
    negative: 'painterly texture, heavy shadows, busy background, photoreal skin',
    motionTolerance: 'low',
  },
  {
    id: 'soft-silicone',
    name: 'Soft Silicone',
    groups: ['character'],
    blurb: 'Squishy matte 3D toys, pastel, subsurface glow.',
    framePrompt:
      'soft matte silicone character render, rounded seamless forms with no sharp edges, ' +
      'pronounced subsurface scattering giving a translucent glow at the edges, ' +
      'pastel palette on a matching pastel seamless backdrop, large soft key light, ' +
      'shallow depth of field, macro product-photography feel',
    animationPrompt:
      'gentle jiggle physics on the soft body, slow macro camera push, ' +
      'light wraps softly as the subject turns',
    negative: 'hard specular highlights, metal, gritty texture, harsh contrast',
    motionTolerance: 'high',
  },
  {
    id: 'retro-airbrush',
    name: 'Retro Airbrush',
    groups: ['character'],
    blurb: '80s airbrushed poster art, chrome and gradients.',
    framePrompt:
      '1980s airbrushed poster illustration, smooth gradient blends with no visible brush strokes, ' +
      'chrome and glass highlights, magenta-to-cyan sunset gradient, fine starfield speckle, ' +
      'grid horizon, glossy saturated finish',
    animationPrompt:
      'slow sweeping highlight travelling across chrome, subtle grid parallax, ' +
      'subject motion kept minimal and graceful',
    negative: 'matte texture, muted palette, hand-drawn linework, grain',
    motionTolerance: 'low',
  },
  {
    id: 'surreal-everyday',
    name: 'Surreal Everyday',
    groups: ['character'],
    blurb: 'Ordinary scenes, one impossible detail, deadpan.',
    framePrompt:
      'deadpan surrealist photograph, ordinary domestic setting shot straight-on with a 50mm lens, ' +
      'flat even daylight, muted realistic palette, one physically impossible element presented ' +
      'completely matter-of-factly, careful symmetrical composition, fine film grain',
    animationPrompt:
      'locked-off tripod camera, the impossible element moves naturally while everything else stays still, ' +
      'the camera holds perfectly still',
    negative: 'fantasy lighting, glow effects, cartoon proportions, motion blur',
    motionTolerance: 'medium',
  },
  {
    id: 'studio-minimal',
    name: 'Studio Minimalist',
    groups: ['character'],
    blurb: 'Clean seamless studio, one light, editorial calm.',
    framePrompt:
      'minimalist studio photograph on a seamless neutral backdrop, single large softbox key ' +
      'with a subtle falloff gradient, restrained neutral palette with one accent colour, ' +
      'clean negative space, 85mm lens, crisp natural skin texture, editorial styling',
    animationPrompt:
      'the camera holds perfectly still, only the one described element moves, ' +
      'lighting stays perfectly stable',
    negative: 'clutter, coloured gels, wide angle distortion, busy patterns',
    motionTolerance: 'medium',
  },
  {
    id: 'watercolour',
    name: 'Watercolour',
    groups: ['character'],
    blurb: 'Wet-on-wet washes, paper bleed, loose edges.',
    framePrompt:
      'loose watercolour illustration on cold-press paper, wet-on-wet colour bleeds and blooms, ' +
      'visible paper tooth, edges left unfinished and fading into white, ' +
      'limited three-colour palette, delicate ink accents, generous white space',
    animationPrompt:
      'pigment blooms spread slowly, paper texture stays fixed, very gentle subject motion, ' +
      'the camera holds perfectly still',
    negative: 'hard outlines, digital gradients, 3d shading, saturated neon',
    motionTolerance: 'low',
  },
  {
    id: 'classic-editorial',
    name: 'Classic Editorial',
    groups: ['character'],
    blurb: 'Magazine photography: warm, natural, believable.',
    framePrompt:
      'natural-light editorial photograph, warm window light with soft directional falloff, ' +
      'lived-in real interior, believable wardrobe and props, 35mm lens at f/2, ' +
      'gentle filmic grade with lifted blacks, subtle grain, authentic skin texture',
    animationPrompt:
      'handheld camera with very slight organic drift, small natural human movement, ' +
      'shallow depth of field holds on the subject',
    negative: 'plastic skin, HDR look, studio strobes, cartoon proportions',
    motionTolerance: 'high',
  },
  {
    id: 'bold-ink-cartoon',
    name: 'Bold Ink Cartoon',
    groups: ['character'],
    blurb: 'Thick black ink, flat saturated fills, big expressive eyes.',
    framePrompt:
      'flat vector cartoon illustration drawn with a very thick marker-weight ink outline of ' +
      'uniform heaviness on every shape, bold graphic linework, ' +
      'oversized round eyes with large white sclera and bold black pupils, exaggerated expression, ' +
      'completely flat unshaded colour fills with at most one darker tone per shape, ' +
      // Measured off the reference with ffmpeg palettegen rather than described
      // by eye. The eyeballed version said "highly saturated" and the model
      // answered with neon pink and lime, which appear nowhere in the source:
      // the real palette sits at 38-58% saturation and is teal-led.
      // Name the hues with hex and stop there. An earlier version added "muted"
      // and "medium saturation" in words on top of the hex and the model washed
      // the whole frame out to pastel — the codes already carry the chroma.
      'a teal-led palette of solid confident colour — teal walls (#3cb0b9, #2f8db0), ' +
      'warm amber and burnt orange floor and props (#e59a33, #aa621f), ' +
      'dusty rose accents (#bc4c77), warm tan skin (#f2c286), ' +
      'outlined in near-black charcoal (#211e1c) rather than pure black, ' +
      'a fully dressed interior set filling the frame edge to edge with colour on every ' +
      'wall and floor, simple geometric props and furniture with clean straight edges, ' +
      'even ambient light with no cast shadows and no gradients, ' +
      'flat head-on staging with walls parallel to the frame and no perspective recession, ' +
      'eye-level medium-wide shot showing the figure from the knees up with the room around them',
    animationPrompt:
      'limited animation: shapes slide and rotate in their own flat plane without deforming, ' +
      'expressive head turns and arm gestures, silhouettes stay readable, ' +
      'locked-off camera, the frame holds perfectly still, ink outlines stay crisp',
    negative:
      'neon colours, fluorescent palette, hot pink, lime green, ' +
      'washed out, pastel, thin delicate linework, fine pen lines, ' +
      'perspective recession, vanishing point, three-quarter room angle, ' +
      'white background, empty background, plain backdrop, white border, vignette, ' +
      'photorealism, 3d render, gradients, cast shadows, surface texture, film grain, ' +
      'depth of field, lens flare, painterly brushwork',
    motionTolerance: 'high',
  },
  {
    id: 'self-filmed-ugc',
    name: 'Self-Filmed UGC',
    groups: ['character'],
    blurb: 'Shot on a phone at arm’s length. Looks unproduced.',
    // The whole value of this look is that it does NOT look advertised, so the
    // prompt has to ask for the flaws: blown windows, no grade, sensor noise.
    // Asking for "high quality" anywhere in here defeats it.
    framePrompt:
      'casual self-filmed phone video still, front-facing camera held at arm’s length, ' +
      'mild wide-angle distortion at the edges of the frame, ' +
      'uncontrolled mixed indoor light with a window blown out behind the subject, ' +
      'no colour grade, slightly flat contrast, visible sensor noise in the shadows, ' +
      'subject fills the frame with their head near the top edge, slightly off-centre, ' +
      'an ordinary lived-in room or car interior with real clutter behind them',
    animationPrompt:
      // No "talks to camera": the clip is silent under a voiceover, so talking
      // is a lip-sync error in every frame. See lib/domain/motion.ts.
      'handheld drift and small corrections as the arm tires, small natural head and ' +
      'eye movement, autofocus hunts slightly, no deliberate camera moves',
    negative:
      'cinematic lighting, colour grading, shallow depth of field, studio lighting, ' +
      'tripod stability, professional framing, bokeh, lens flare, staged set',
    motionTolerance: 'high',
  },
  {
    id: 'hyper-realism',
    name: 'Hyper-Realism',
    groups: ['character', 'explainer'],
    blurb: 'Maximum photographic detail, no stylisation at all.',
    framePrompt:
      'hyper-detailed photographic realism, visible skin pores and individual hairs, ' +
      'fabric weave and surface micro-texture resolved, natural high dynamic range, ' +
      '50mm lens at f/4 so the whole subject stays sharp, even neutral daylight, ' +
      'neutral colour with no grade applied',
    animationPrompt:
      'restrained natural movement, camera locked on a tripod, ' +
      'detail holds sharp throughout the move',
    negative:
      'illustration, painterly, cartoon, stylised, smoothed skin, beauty retouching, ' +
      'heavy colour grade, motion blur',
    motionTolerance: 'high',
  },
  {
    id: 'hybrid-real',
    name: 'Hybrid Real',
    groups: ['character', 'explainer'],
    blurb: 'Drawn subject standing in a real photographed world.',
    framePrompt:
      'a flatly shaded illustrated subject with clean graphic outlines composited into a ' +
      'genuine photograph, the background fully photographic with real depth of field and ' +
      'real directional light, the drawn subject grounded by a soft contact shadow that ' +
      'matches the photograph’s light direction, deliberate contrast between the drawn ' +
      'subject and the photographic world around it',
    animationPrompt:
      'the illustrated subject moves in its own flat plane while the photographed ' +
      'background stays still, the contact shadow tracks with it, the camera holds perfectly still',
    negative:
      'fully illustrated background, fully photographic subject, 3d rendered subject, ' +
      'matching art styles, seamless blending',
    motionTolerance: 'medium',
  },

  // ── Looks that serve both axes ─────────────────────────────────────────────
  {
    id: 'pixar-character',
    name: 'Pixar Character',
    groups: ['character', 'explainer'],
    blurb: 'Big-studio 3D animation warmth.',
    framePrompt:
      'feature-quality stylised 3d animation still, appealing rounded character design with ' +
      'large expressive eyes, soft global illumination with warm bounce light, ' +
      'subtle subsurface scattering on skin, shallow cinematic depth of field, ' +
      'richly dressed but uncluttered set',
    animationPrompt:
      'smooth animation-principled motion with anticipation and follow-through, ' +
      'gentle dolly, expressive eyes and brows with the mouth closed',
    negative: 'uncanny realism, flat lighting, harsh shadows, low-poly',
    motionTolerance: 'high',
  },
  {
    id: 'cartoon-character',
    name: 'Cartoon Character',
    groups: ['character', 'explainer'],
    blurb: 'Flat vector cartoon, bold shapes, friendly.',
    framePrompt:
      'flat vector cartoon illustration, bold simple shapes with uniform outlines, ' +
      'friendly rounded character design, cheerful saturated palette of four colours, ' +
      // "simple iconographic background" produced a mostly-white frame with a
      // few floating props. A video pipeline needs a scene, not a diagram: the
      // background has to be stated as coloured and full-bleed.
      'a simple iconographic setting rendered in flat colour filling the whole frame ' +
      'edge to edge, no gradients',
    animationPrompt:
      'clean shape-based motion, elements slide and pop rather than deform, ' +
      'flat colours stay perfectly flat',
    negative:
      'white background, empty background, plain backdrop, ' +
      'texture, realistic shading, depth of field, photographic elements',
    motionTolerance: 'high',
  },
  {
    id: 'zac-d-films',
    name: 'Zac D Films',
    groups: ['character', 'explainer'],
    blurb: 'Hyperreal macro science footage.',
    framePrompt:
      'hyperreal macro science documentary frame, extreme close-up with razor-thin depth of field, ' +
      'wet translucent organic surfaces catching a hard rim light, ' +
      'deep blue-and-crimson grade, floating particulate in the fluid, ' +
      'shot on a probe lens',
    animationPrompt:
      'slow probe-lens travel through the scene, particles drift on fluid currents, ' +
      'focus rack from foreground to subject',
    negative: 'cartoon, flat colour, dry surfaces, wide establishing shots',
    motionTolerance: 'medium',
  },
  {
    id: 'needle-felt',
    name: 'Needle Felt',
    groups: ['character', 'explainer'],
    blurb: 'Fuzzy wool craft, every fibre visible.',
    framePrompt:
      'needle-felted wool sculpture photographed in macro, visible individual fibres and ' +
      'fuzzy silhouette, slightly imperfect handmade forms, soft diffused daylight, ' +
      'warm natural wool palette, felt-covered surroundings, shallow depth of field',
    animationPrompt:
      'stop-motion cadence with tiny imperfect jitters between poses, ' +
      'loose fibres catch the light, slow macro push',
    negative: 'smooth surfaces, digital gradients, glossy highlights, fast motion',
    motionTolerance: 'low',
  },
  {
    id: 'paper-animation',
    name: 'Paper Animation',
    groups: ['character', 'explainer'],
    blurb: 'Layered cut-paper with real drop shadows.',
    framePrompt:
      'layered cut-paper craft scene, each element a separate paper layer with a visible ' +
      'edge thickness and a soft real drop shadow onto the layer beneath, ' +
      'matte coloured card stock, subtle paper fibre texture, ' +
      'raking light from the upper left to reveal depth',
    animationPrompt:
      'paper layers slide in their own planes with parallax, shadows shift accurately, ' +
      'nothing bends or morphs',
    negative: 'volumetric 3d, glossy surfaces, photorealistic materials, motion blur',
    motionTolerance: 'medium',
  },
  {
    id: 'cinematic-claymation',
    name: 'Cinematic Claymation',
    groups: ['character', 'explainer'],
    blurb: 'Handmade plasticine, thumbprints and all.',
    framePrompt:
      'cinematic stop-motion claymation frame, plasticine surfaces showing fingerprints and ' +
      'tool marks, slightly uneven handmade forms, practical miniature set with real lighting, ' +
      'warm tungsten key with a cool fill, shallow macro depth of field',
    animationPrompt:
      'stop-motion timing at a deliberate cadence, small frame-to-frame imperfections, ' +
      'clay surfaces subtly shift, slow miniature-scale camera move',
    negative: 'smooth cg surfaces, perfect symmetry, digital gradients, fast whip pans',
    motionTolerance: 'low',
  },
  {
    id: 'miniature-diorama',
    name: 'Miniature Diorama',
    groups: ['character', 'explainer'],
    blurb: 'Tilt-shift model world, tiny and precise.',
    framePrompt:
      'miniature diorama photographed with a tilt-shift lens, exaggerated shallow focus band, ' +
      'hand-built model materials with visible scale texture, ' +
      'bright directional light mimicking sunlight, saturated toy-like palette, ' +
      'high angle looking down into the set',
    animationPrompt:
      'slow crane move over the miniature set, focus band stays shallow, ' +
      'small elements move at miniature scale',
    negative: 'full-scale realism, deep focus, human-scale camera height',
    motionTolerance: 'medium',
  },
  {
    id: 'retro-toy',
    name: 'Retro Toy',
    groups: ['character', 'explainer'],
    blurb: 'Scuffed vintage plastic toys, catalogue-lit.',
    framePrompt:
      'vintage plastic toy photographed for a 1970s catalogue, moulded seam lines and ' +
      'light scuffing on the plastic, slightly faded primary colours, ' +
      'flat even product lighting on a coloured paper sweep, mild lens softness, ' +
      'analogue photographic grain',
    animationPrompt:
      'stiff mechanical articulation limited to real joints, slow product-turntable rotation',
    negative: 'organic deformation, modern materials, cinematic grade, motion blur',
    motionTolerance: 'low',
  },
];

/**
 * The camera mode of every style, in one table so it can be reviewed at a
 * glance and checked for completeness (verify:domain fails on a style with
 * no entry, or a locked style whose motion text still asks for a move).
 */
export const STYLE_CAMERA: Record<string, CameraMode> = {
  'rubber-hose': 'locked',
  'comic-print': 'moving',
  'cinematic-anime': 'moving',
  'sketch-2d3d': 'moving',
  'soft-silicone': 'moving',
  'retro-airbrush': 'moving',
  'surreal-everyday': 'locked',
  'studio-minimal': 'locked',
  watercolour: 'locked',
  'classic-editorial': 'handheld',
  'bold-ink-cartoon': 'locked',
  'self-filmed-ugc': 'handheld',
  'hyper-realism': 'locked',
  'hybrid-real': 'locked',
  'pixar-character': 'moving',
  'cartoon-character': 'locked',
  'zac-d-films': 'moving',
  'needle-felt': 'moving',
  'paper-animation': 'moving',
  'cinematic-claymation': 'moving',
  'miniature-diorama': 'moving',
  'retro-toy': 'moving',
};
for (const s of STYLES) s.camera = STYLE_CAMERA[s.id];

export const ALL_STYLES: StylePreset[] = STYLES;

/** The two pickers, derived — never hand-maintained alongside the library. */
export const CHARACTER_STYLES: StylePreset[] = STYLES.filter((s) =>
  s.groups.includes('character'),
);
export const EXPLAINER_STYLES: StylePreset[] = STYLES.filter((s) =>
  s.groups.includes('explainer'),
);

/**
 * Filename of the anchor image for one (style, axis) pair.
 *
 * Lives here, not in the generator, because the wizard has to build the exact
 * same name to display it. Two copies of this rule would drift the day someone
 * adds a third axis.
 *
 * Full size:  public/styles/<name>            — reference fed back to the model
 * Thumbnail:  public/styles/preview/<name>    — what the picker draws
 */
export function anchorName(styleId: string, group: ShotType): string {
  return `${styleId}-${group}.jpg`;
}

const BY_ID = new Map(STYLES.map((s) => [s.id, s]));
export function getStyle(id: string): StylePreset | undefined {
  return BY_ID.get(id);
}

/**
 * Sentinels. Both axes can be switched off, which is how an ad ends up made
 * entirely of one kind of shot: character Off gives an all-explainer ad (a pure
 * mechanism explainer with no people), explainer Off gives an all-character one.
 *
 * They cannot BOTH be off — that asks for an ad with no style at all — and the
 * wizard is what prevents it; resolveStyleId throws rather than guessing.
 */
export const CHARACTER_OFF = 'off';
export const EXPLAINER_OFF = 'off';
export const EXPLAINER_AUTO = 'auto';
export type ExplainerOverride = string; // a style id, or one of the two sentinels

/**
 * Resolve which style a segment should use.
 * `plannerChoice` is only consulted under `auto`.
 */
export function resolveStyleId(
  shotType: ShotType,
  characterStyleId: string,
  explainerOverride: ExplainerOverride,
  plannerChoice?: string | null,
): string {
  const characterOff = characterStyleId === CHARACTER_OFF;
  const explainerOff = explainerOverride === EXPLAINER_OFF;

  if (characterOff && explainerOff) {
    throw new Error('Both style axes are off — a run needs at least one style.');
  }

  // The explainer side, resolved once: every branch below may need it.
  const explainerStyleId = explainerOff
    ? characterStyleId
    : explainerOverride === EXPLAINER_AUTO
      ? (plannerChoice ?? characterStyleId)
      : explainerOverride;

  if (shotType === 'character') {
    // With no character style chosen, a character shot still has to be drawn in
    // SOMETHING, and the only thing the user picked is the explainer look.
    return characterOff ? explainerStyleId : characterStyleId;
  }
  return explainerStyleId;
}
