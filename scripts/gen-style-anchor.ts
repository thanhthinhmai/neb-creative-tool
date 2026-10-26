/**
 * Render a style preset so it can be judged. Run:
 *   npm run style:anchor -- bold-ink-cartoon
 *   npm run style:anchor -- all
 *
 * Costs $0.039 per image (nano-banana). `all` is the whole library.
 *
 * Two jobs, one image:
 *   - the ANCHOR handed to nano-banana as a reference on every frame of a run,
 *     which locks the look far harder than a text fragment can, and
 *   - the proof the preset works at all. A style in this library is otherwise
 *     just prose someone wrote: nothing tells you whether the vendor renders
 *     what the words describe until you look at one.
 *
 * The subject is fixed per shot type and deliberately neutral, so the only
 * variable between two anchors is the style, and so an anchor can never drag
 * subject matter into a run that references it. See SUBJECT.
 */
import { existsSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ALL_STYLES, getStyle, anchorName, type StylePreset } from '../lib/domain/styles';
import type { ShotType } from '../lib/domain/types';
import { FalImageProvider } from '../lib/providers/fal';
import { run } from '../lib/render/ffmpeg';

/**
 * One fixed subject per shot type, never per style.
 *
 * Fixed, so the only thing that varies between two anchors is the style itself.
 * Per shot type, because an explainer preset exists to draw a mechanism and
 * judging it on a portrait tests the wrong thing: `zac-d-films` ("hyperreal
 * macro science, probe lens, wet organic surfaces") looked broken when asked
 * for a man holding a mug, because a man holding a mug has no mechanism in it.
 *
 * These are also the images handed forward as reference on every frame, so each
 * one has to be the kind of picture its style will really be asked for.
 */
const SUBJECT: Record<string, string> = {
  character:
    'A man in his thirties stands in a small kitchen holding a mug, ' +
    'three-quarter view, waist up, looking slightly off camera',
  explainer:
    'A cutaway cross-section of a human knee joint, the cartilage layer between ' +
    'the bones picked out clearly, nothing else in frame',
};

const OUT_DIR = join('public', 'styles');

/**
 * The full-size anchor and the thumbnail the wizard shows are NOT the same file.
 *
 * The anchor is handed to the image model as a reference, where resolution is
 * the whole point. The wizard draws it into a ~140px cell in a grid of nineteen:
 * serving the 768x1344 original there cost 5.3MB of images to render one step of
 * a form. Same picture, two jobs, two files.
 */
const PREVIEW_DIR = join(OUT_DIR, 'preview');
const PREVIEW_WIDTH = 320;

async function one(style: StylePreset, group: ShotType) {
  const subject = SUBJECT[group];
  if (!subject) throw new Error(`no anchor subject defined for shot type "${group}"`);

  const prompt = `${subject}. ${style.framePrompt}`;
  const t0 = Date.now();
  const { imageUrl } = await new FalImageProvider().generate({
    prompt,
    negative: style.negative,
    aspectRatio: '9:16',
  });

  const res = await fetch(imageUrl);
  if (!res.ok) throw new Error(`could not fetch the generated image: ${res.status}`);
  const file = join(OUT_DIR, anchorName(style.id, group));
  await writeFile(file, Buffer.from(await res.arrayBuffer()));

  const preview = join(PREVIEW_DIR, anchorName(style.id, group));
  await run(['-i', file, '-vf', `scale=${PREVIEW_WIDTH}:-2`, '-q:v', '5', preview]);

  console.log(
    `  ${style.id.padEnd(20)} ${group.padEnd(10)} ` +
      `${((Date.now() - t0) / 1000).toFixed(1)}s  -> ${file}`,
  );
}

/** Every (style, axis) pair the library asks for, in library order. */
function allPairs(): [StylePreset, ShotType][] {
  return ALL_STYLES.flatMap((s) => s.groups.map((g) => [s, g] as [StylePreset, ShotType]));
}

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('usage: npm run style:anchor -- <styleId|all> [--missing]');
    console.error(`styles: ${ALL_STYLES.map((s) => s.id).join(', ')}`);
    process.exitCode = 1;
    return;
  }

  await mkdir(PREVIEW_DIR, { recursive: true });

  let pairs = allPairs();
  if (arg !== 'all') {
    const style = getStyle(arg);
    if (!style) {
      console.error(`unknown style "${arg}"`);
      process.exitCode = 1;
      return;
    }
    pairs = pairs.filter(([s]) => s.id === style.id);
  }

  // Anchors cost money, so re-running after adding one style should not repay
  // for the other thirty. --missing generates only what is not on disk yet.
  if (process.argv.includes('--missing')) {
    const before = pairs.length;
    pairs = pairs.filter(([s, g]) => !existsSync(join(OUT_DIR, anchorName(s.id, g))));
    console.log(`\n${before - pairs.length} anchor(s) already on disk, skipping them`);
  }

  if (!pairs.length) {
    console.log('\nnothing to generate\n');
    return;
  }

  console.log(`\ngenerating ${pairs.length} anchor(s) — $${(pairs.length * 0.039).toFixed(2)}\n`);
  for (const [style, group] of pairs) await one(style, group);
  console.log('');
}

main().catch((err) => {
  console.error('\nFAILED:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
