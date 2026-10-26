/**
 * Reference images, end to end. Run: npm run e2e:refs
 *
 * The product image is the one reference that matters commercially: without it
 * the model invents a bottle, and anyone who knows the product sees a fake. So
 * this asserts the two halves that make it work:
 *
 *   1. The bytes can reach the vendor at all. Our files live under
 *      /generated/..., a URL only this machine serves — fal runs on fal's
 *      servers and cannot fetch localhost. They travel as a base64 data URI
 *      instead (verified against the live fal API before this was built).
 *   2. The product image lands on the shots that SHOW the product, and nowhere
 *      else. Attaching it to every frame would push the product into scenes
 *      the script never mentions it in, and crowd out the continuity frame that
 *      keeps a face consistent.
 *
 * Mock providers only — costs nothing.
 */
import { asc, eq, inArray } from 'drizzle-orm';
import * as credits from '../lib/db/credits';
import { creditLedger } from '../lib/db/schema';
import { estimateRun } from '../lib/domain/pricing';
import { currentPriceSheet } from '../lib/domain/priceSheet';
import { settleRun } from '../lib/domain/quote';
import { probeDuration } from '../lib/render/ffmpeg';
import { localPath } from '../lib/storage';
import type { GenLength } from '../lib/domain/types';
import { db, pool } from '../lib/db';
import { runs, segments, references, characters } from '../lib/db/schema';
import { testBrand } from './_harness';
import { quoteRun } from '../lib/domain/quote';
import { save, readAsDataUri } from '../lib/storage';
import { executeRun } from '../lib/queue/orchestrator';
import { mockImageCalls } from '../lib/providers';
import { makeImage } from '../lib/render/placeholder';

const SCRIPT = [
  'How does a 47 year old mum of three have more energy at 4pm than her 22 year old daughter?',
  "It's not coffee. She quit two years ago because it was making the afternoon crash worse.",
  'Inside every cell there is a tiny engine that turns food into usable energy.',
  'She takes one capsule with breakfast, and the engines get their fuel back.',
  'Tap below and try it for thirty days. If nothing changes, you pay nothing.',
].join(' ');

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

async function main() {
  process.env.PLANNER ??= 'mock';
  process.env.MEDIA_PROVIDERS = 'mock';
  process.env.TTS_PROVIDER = 'mock';
  process.env.IMAGE_PROVIDER = 'mock';
  process.env.VIDEO_PROVIDER = 'mock';
  delete process.env.MOCK_IMAGE_FAIL_RATE;

  // The pack-shot checks assert on money, so this suite charges for its own run.
  process.env.BILLING = 'on';

  const brand = await testBrand();

  // ── 1. The bytes can reach a vendor ──────────────────────────────────────
  console.log('\n── a stored image can be handed to a vendor ──');

  const png = await makeImage({ seed: 'product', aspectRatio: '1:1', label: 'product' });
  const stored = await save({ data: png, ext: 'png', key: `e2e-refs product ${Date.now()}` });

  const dataUri = await readAsDataUri(stored.url);
  check('a local file becomes a data URI', Boolean(dataUri?.startsWith('data:image/png;base64,')));
  check(
    'the bytes survive the round trip',
    Buffer.from(dataUri!.split(',')[1], 'base64').equals(png),
    `${png.length} bytes`,
  );
  check(
    'a vendor URL is left alone, not mangled into one',
    (await readAsDataUri('https://v3b.fal.media/files/b/x.jpg')) === null,
  );
  check('a mock:// URL is left alone too', (await readAsDataUri('mock://frame/x.png')) === null);

  // ── 2. It reaches the right shots ────────────────────────────────────────
  console.log('\n── the product image lands only on product shots ──');

  const [ref] = await db
    .insert(references)
    .values({
      brandId: brand.id,
      kind: 'product',
      url: stored.url,
      label: 'Test bottle',
      notes: 'green bottle, gold cap',
    })
    .returning();

  const quote = quoteRun({ script: SCRIPT, speed: 1.1 });
  const [run] = await db
    .insert(runs)
    .values({
      brandId: brand.id,
      name: `refs ${new Date().toISOString().slice(11, 19)}`,
      script: SCRIPT,
      characterStyleId: 'classic-editorial',
      explainerOverride: 'auto',
      voiceId: 'house-f1',
      speed: 1.1,
      aspectRatio: '9:16',
      mode: 'full_auto',
      status: 'queued',
      referenceIds: [ref.id],
      estimate: quote.estimate,
    })
    .returning();

  await credits.hold({
    brandId: brand.id,
    amount: quote.hold,
    runId: run.id,
    reason: 'e2e-refs',
  });

  mockImageCalls.length = 0;
  await executeRun(run.id);

  const rows = await db
    .select()
    .from(segments)
    .where(eq(segments.runId, run.id))
    .orderBy(asc(segments.index));

  // The pack shot is built from the photo, not given it as a reference, so it
  // is checked separately below.
  const productShots = rows.filter((r) => r.productInShot && !r.productHero);
  const otherShots = rows.filter((r) => !r.productInShot);

  // Without a shot of each kind the checks below would pass for the wrong reason.
  check(
    'the plan has both product shots and shots without it',
    productShots.length > 0 && otherShots.length > 0,
    `${productShots.length} with product, ${otherShots.length} without`,
  );

  // The sent prompt is the reference guide followed by the frame prompt
  // (compose.withReferenceGuide), so a call is matched on how it ends.
  const sent = (c: { prompt: string }, framePrompt: string | undefined) =>
    Boolean(framePrompt) && (c.prompt === framePrompt || c.prompt.endsWith(`

${framePrompt}`));
  const callFor = (framePrompt: string) => mockImageCalls.find((c) => sent(c, framePrompt));
  const carried = (r: (typeof rows)[number]) =>
    (callFor(r.framePrompt)?.referenceUrls ?? []).includes(stored.url);

  check('every product shot was given the product image', productShots.every(carried));
  check('no other shot was given it', !otherShots.some(carried));
  check(
    'the product comes first, ahead of the continuity frame',
    productShots.every((r) => (callFor(r.framePrompt)?.referenceUrls ?? [])[0] === stored.url),
  );
  check(
    'no request exceeds the three references the vendor accepts',
    mockImageCalls.every((c) => (c.referenceUrls ?? []).length <= 3),
    `max ${Math.max(...mockImageCalls.map((c) => (c.referenceUrls ?? []).length))}`,
  );

  // The product reference must not have displaced the face. Identity is held
  // by the character's portrait (lib/queue/identity.ts); the previous frame is
  // only a fallback when there is no portrait.
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const portraits = new Map(
    (await db.select().from(characters).where(eq(characters.runId, run.id))).map((c) => [
      c.key,
      c.identityFrameUrl,
    ]),
  );
  const people = rows.filter((r) => r.frameUrl && r.characterKey && r.mediaSource !== 'reference');
  const identityOf = (r: (typeof rows)[number]) =>
    portraits.get(r.characterKey!) ??
    (r.continuityRef ? byKey.get(r.continuityRef)?.frameUrl : null) ??
    null;
  check(
    'character shots still receive their identity reference',
    people.length > 0 &&
      people.every((r) => {
        const id = identityOf(r);
        return !id || (callFor(r.framePrompt)?.referenceUrls ?? []).includes(id);
      }),
    `${people.length} character shots, ${[...portraits.values()].filter(Boolean).length} portrait(s)`,
  );
  // The bug the portrait fixes: the previous frame was edited rather than
  // looked at, so its whole setting (a car) was carried into a shot written to
  // be at a desk. With a portrait, the previous frame must not be sent at all.
  check(
    'with a portrait, no shot is also handed the previous frame',
    people
      .filter((r) => portraits.get(r.characterKey!) && r.continuityRef)
      .every((r) => {
        const prev = byKey.get(r.continuityRef!)?.frameUrl;
        return !prev || !(callFor(r.framePrompt)?.referenceUrls ?? []).includes(prev);
      }),
  );

  // ── 3. The pack shot is the photograph, not a drawing of it ──────────────
  //
  // Image models cannot write text: a generated label is always gibberish, and
  // the label is the one thing a viewer checks against the shelf. So the hero
  // shot is built from the uploaded photo and never generated.
  console.log('\n── the pack shot is built from the real photo ──');

  const [after] = await db.select().from(runs).where(eq(runs.id, run.id));
  const heroes = rows.filter((r) => r.productHero);
  check('the plan marks a pack shot', heroes.length === 1, `${heroes.length} marked`);

  const hero = heroes[0];
  check('its frame IS the uploaded photo', hero?.frameUrl === stored.url, hero?.frameUrl ?? 'none');
  check('it is recorded as built from a reference', hero?.mediaSource === 'reference');
  check(
    'no image was generated for it',
    !mockImageCalls.some((c) => sent(c, hero?.framePrompt)),
  );

  const heroClip = hero?.videoUrl ? localPath(hero.videoUrl) : null;
  check('it still produced a clip', Boolean(heroClip), hero?.videoUrl ?? 'none');
  if (heroClip) {
    const seconds = await probeDuration(heroClip);
    check(
      'the clip runs for the segment length',
      Math.abs(seconds - hero.genLength) < 0.2,
      `${seconds.toFixed(2)}s vs ${hero.genLength}s`,
    );
  }

  // ── Money: our own ffmpeg is not billed to the customer ──────────────────
  const prices = currentPriceSheet();
  const costOf = (list: typeof rows) =>
    estimateRun(
      {
        audioSeconds: after.audioSeconds ?? 0,
        scriptChars: SCRIPT.length,
        genLengths: list
          .filter((r) => r.videoUrl)
          .map((r) => (r.generatedSeconds ?? r.genLength) as GenLength),
        endFrameCount: list.filter((r) => r.endFrameUrl).length,
        frameOnlyCount: list.filter((r) => r.frameUrl && !r.videoUrl).length,
        plannerUsd: after.plannerUsd ?? 0,
      },
      prices,
    );

  const boughtOnly = costOf(rows.filter((r) => r.mediaSource === 'generated'));
  const ifBilled = costOf(rows);
  const ledger = await db.select().from(creditLedger).where(eq(creditLedger.runId, run.id));
  const charged = -ledger.reduce((a, l) => a + l.delta, 0);

  check(
    'billing the pack shot would cost more — so this check can fail',
    ifBilled.total > boughtOnly.total,
    `${ifBilled.total} vs ${boughtOnly.total}`,
  );
  check(
    'the charge excludes the locally built shot',
    Math.abs(charged - settleRun({ quoted: quote.estimate.total, actual: boughtOnly }).charge) < 0.011,
    `charged ${charged.toFixed(3)}`,
  );

  // ── 4. A run with no references behaves as before ────────────────────────
  console.log('\n── a run with no references is unchanged ──');
  const [plain] = await db
    .insert(runs)
    .values({
      brandId: brand.id,
      name: `refs-none ${new Date().toISOString().slice(11, 19)}`,
      script: SCRIPT,
      characterStyleId: 'classic-editorial',
      explainerOverride: 'auto',
      voiceId: 'house-f1',
      speed: 1.1,
      aspectRatio: '9:16',
      mode: 'full_auto',
      status: 'queued',
      estimate: quote.estimate,
    })
    .returning();

  mockImageCalls.length = 0;
  await executeRun(plain.id);
  check(
    'no reference image is invented for it',
    !mockImageCalls.some((c) => (c.referenceUrls ?? []).includes(stored.url)),
  );

  await db.delete(references).where(inArray(references.id, [ref.id]));

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
