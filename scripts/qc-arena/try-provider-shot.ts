// One image and one clip through the same provider code the worker runs (lib/providers), on one
// Flow account (choice "flow:<model>@<account>") — Flow's marks come out on save. Saved to /generated only.
//   npx tsx --env-file=.env.local scripts/qc-arena/try-provider-shot.ts <account> [endImageUrl] [--start=<imageUrl> to skip the image]
import { imageProviderFor, videoProviderFor } from '../../lib/providers';
import { pool } from '../../lib/db';
(async () => {
  const startArg = process.argv.find((a) => a.startsWith('--start='))?.slice(8);
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const account = args[0] ?? 'flow-2';
  const t0 = Date.now();
  const image = startArg ? { imageUrl: startArg } : await imageProviderFor(`flow:Nano Banana Pro@${account}`).generate({
    prompt: 'A black football jersey with white numbers hanging on a wooden hanger against a dark wall with soft pink neon light, photo',
    aspectRatio: '9:16',
  } as never);
  console.log(`image ${image.imageUrl} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  const t1 = Date.now();
  const clip = await videoProviderFor(`flow:Omni 1.2 Flash@${account}`).generate({
    prompt: 'The jersey sways gently on its hanger; the neon light glows softly. The camera slowly pushes in.',
    aspectRatio: '9:16', lengthS: 4, startFrameUrl: image.imageUrl, endFrameUrl: args[1] ?? image.imageUrl,
  } as never);
  console.log(`clip ${clip.videoUrl} ${clip.durationS}s in ${((Date.now() - t1) / 1000).toFixed(0)}s`);
  const guard = setTimeout(() => process.exit(0), 15_000);
  await pool.end(); clearTimeout(guard); process.exit(0);
})().catch((e) => { console.error('FAIL', e instanceof Error ? e.message : e); process.exit(1); });
