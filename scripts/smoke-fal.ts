/**
 * Live smoke test against fal.ai. Costs real money — a few cents.
 *
 *   FAL_KEY=... npx tsx scripts/smoke-fal.ts
 *   FAL_KEY=... npx tsx scripts/smoke-fal.ts --video    (also generates a clip)
 *
 * Exists because the fal adapter is the one part of this system that cannot be
 * verified against mocks: the request shapes came from fal's published schemas,
 * not from a run. Everything else in the pipeline has a mock path and is covered
 * by `npm run e2e`. This is the check that the vendor agrees with those schemas.
 */
import { FalImageProvider, FalVideoProvider } from '../lib/providers/fal';

const WITH_VIDEO = process.argv.includes('--video');

async function main() {
  if (!process.env.FAL_KEY) {
    console.error(
      'FAL_KEY is not set. Get one at https://fal.ai/dashboard/keys, then:\n' +
        '  FAL_KEY=xxx npx tsx scripts/smoke-fal.ts',
    );
    process.exitCode = 1;
    return;
  }

  const image = new FalImageProvider();
  console.log(`\nimage provider: ${image.name}`);
  console.log('generating a 9:16 starter frame…');

  const t0 = Date.now();
  const frame = await image.generate({
    prompt:
      'A woman in her late forties sits at a sunlit kitchen counter, mid-thought, ' +
      'natural-light editorial photograph, warm window light, 35mm lens at f/2, subtle grain',
    negative: 'plastic skin, HDR look, cartoon proportions',
    aspectRatio: '9:16',
  });
  console.log(`  ok in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(`  ${frame.imageUrl}`);

  // The identity-continuity path: the same call, but seeded with the frame we
  // just made. This is what keeps a face consistent across twenty shots.
  console.log('\ngenerating a second frame using the first as an identity reference…');
  const t1 = Date.now();
  const frame2 = await image.generate({
    prompt: 'The same woman, now standing by a window holding a mug, three-quarter view',
    aspectRatio: '9:16',
    referenceUrls: [frame.imageUrl],
  });
  console.log(`  ok in ${((Date.now() - t1) / 1000).toFixed(1)}s`);
  console.log(`  ${frame2.imageUrl}`);

  if (!WITH_VIDEO) {
    console.log('\nSkipping video (costs more). Re-run with --video to test it.\n');
    return;
  }

  const video = new FalVideoProvider();
  console.log(`\nvideo provider: ${video.name}`);
  console.log(`  supported lengths: ${video.supportedLengths.join(', ')}s`);
  console.log('animating the first frame (5s, no vendor audio)…');

  const t2 = Date.now();
  const clip = await video.generate({
    startFrameUrl: frame.imageUrl,
    prompt: 'She shifts her weight and glances toward the window; the camera drifts slowly left',
    lengthS: 5,
    aspectRatio: '9:16',
  });
  console.log(`  ok in ${((Date.now() - t2) / 1000).toFixed(1)}s`);
  console.log(`  ${clip.videoUrl}  (${clip.durationS}s)`);
  console.log('\nAll fal calls succeeded.\n');
}

main().catch((err) => {
  console.error('\nFAILED:', err instanceof Error ? err.message : err);
  if (err && typeof err === 'object' && 'body' in err) {
    console.error('response body:', JSON.stringify((err as { body: unknown }).body, null, 2));
  }
  process.exitCode = 1;
});
