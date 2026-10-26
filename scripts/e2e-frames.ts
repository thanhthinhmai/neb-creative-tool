/**
 * The frame-failure path, end to end. Run: npm run e2e:frames
 *
 * A starter frame that fails used to throw away the whole run: every other
 * frame, the voiceover and the plan had already been paid for at the vendor,
 * the user was refunded all of it, and had to pay for voiceover and planning
 * again to try once more. It now behaves like a failed clip — the run finishes,
 * the shot arrives in the editor flagged for review, and it is fixed there for
 * the price of one shot.
 *
 * Also covers two money rules that path depends on, and the continuity chain,
 * which was found broken while rewriting the same loop:
 *   - settlement charges only what was DELIVERED (a failed clip used to be
 *     billed as if it had arrived, then billed again to regenerate it)
 *   - a run where every frame fails still fails, and is charged only what the
 *     vendors billed before it stopped (voiceover and plan), not refunded
 *   - a shot whose character appeared earlier is actually handed that earlier
 *     frame as a reference (it used to start before the frame existed)
 *
 * Mock providers only — costs nothing.
 */
import { asc, eq } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { runs, segments, creditLedger, characters } from '../lib/db/schema';
import { testBrand } from './_harness';
import * as credits from '../lib/db/credits';
import { quoteRun, settleRun } from '../lib/domain/quote';
import { estimateRun } from '../lib/domain/pricing';
import { currentPriceSheet } from '../lib/domain/priceSheet';
import { executeRun } from '../lib/queue/orchestrator';
import { mockImageCalls } from '../lib/providers';
import type { GenLength } from '../lib/domain/types';

const SCRIPT = [
  'How does a 47 year old mum of three have more energy at 4pm than her 22 year old daughter?',
  "It's not coffee. She quit two years ago because it was making the afternoon crash worse, not better.",
  "It's not the gym. She trains twice a week, same as she has for a decade.",
  "And it's not hormone therapy. She's never been near a prescription for it.",
  'What she changed was smaller than all three of those, and it takes her about four seconds a day.',
  'Inside every cell there is a tiny engine that turns food into usable energy.',
  'After forty, those engines start running on a fraction of the fuel they used to.',
  'That is why the tiredness feels different now, and why sleeping more does not fix it.',
  'She takes one capsule with breakfast, and the engines get their fuel back.',
  'Tap below and try it for thirty days. If nothing changes, you pay nothing.',
].join(' ');

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

async function startRun(brandId: string, name: string) {
  const quote = quoteRun({ script: SCRIPT, speed: 1.1 });
  const [run] = await db
    .insert(runs)
    .values({
      brandId,
      name,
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
  await credits.hold({ brandId, amount: quote.hold, runId: run.id, reason: 'e2e-frames' });
  return { run, quote };
}

async function ledgerNet(runId: string) {
  const rows = await db.select().from(creditLedger).where(eq(creditLedger.runId, runId));
  return rows.reduce((a, l) => a + l.delta, 0);
}

async function main() {
  // This suite asserts on the ledger, so it charges for its own run regardless
  // of the app default (off — see lib/domain/billing.ts).
  process.env.BILLING = 'on';
  process.env.PLANNER ??= 'mock';
  process.env.MEDIA_PROVIDERS = 'mock';
  process.env.TTS_PROVIDER = 'mock';
  process.env.IMAGE_PROVIDER = 'mock';
  process.env.VIDEO_PROVIDER = 'mock';

  const brand = await testBrand();

  // ── A. Some frames fail ─────────────────────────────────────────────────
  console.log('\n── A. some starter frames fail ──');
  process.env.MOCK_IMAGE_FAIL_RATE = '0.35';
  mockImageCalls.length = 0;

  const before = await credits.balance(brand.id);
  const { run, quote } = await startRun(brand.id, `frames-partial ${Date.now()}`);
  await executeRun(run.id);

  const [after] = await db.select().from(runs).where(eq(runs.id, run.id));
  const rows = await db
    .select()
    .from(segments)
    .where(eq(segments.runId, run.id))
    .orderBy(asc(segments.index));

  const frameless = rows.filter((r) => !r.frameUrl);
  const withFrame = rows.filter((r) => r.frameUrl);

  // Without at least one failure and one success, every check below would
  // pass for the wrong reason.
  check(
    'the scenario actually has both failed and good frames',
    frameless.length > 0 && withFrame.length > 0,
    `${frameless.length} failed, ${withFrame.length} ok of ${rows.length}`,
  );
  check('the run still reaches ready', after.status === 'ready', after.error ?? '');
  check(
    'every frameless shot is flagged for review in the editor',
    frameless.every((r) => r.state === 'needs_review' && r.qualityFlags.includes('frame_failed')),
  );
  check(
    'no video was attempted for a frameless shot',
    frameless.every((r) => !r.videoUrl && r.generatedSeconds === null),
  );
  check(
    'the timeline still tiles the audio with no gaps',
    rows.every((r, i) => i === 0 || Math.abs(r.startS - rows[i - 1].endS) < 0.001),
  );

  // ── Money: charged for what arrived, once ────────────────────────────────
  const delivered = rows.filter((r) => r.videoUrl);
  const expectedActual = estimateRun(
    {
      audioSeconds: after.audioSeconds ?? 0,
      scriptChars: SCRIPT.length,
      genLengths: delivered.map((r) => (r.generatedSeconds ?? r.genLength) as GenLength),
      endFrameCount: rows.filter((r) => r.endFrameUrl).length,
      frameOnlyCount: rows.filter((r) => r.frameUrl && !r.videoUrl).length,
      plannerUsd: after.plannerUsd ?? 0,
    },
    currentPriceSheet(),
  );
  const expected = settleRun({ quoted: quote.estimate.total, actual: expectedActual }).charge;
  const charged = -(await ledgerNet(run.id));

  check(
    'the charge is exactly what was delivered',
    Math.abs(charged - expected) < 0.011,
    `charged ${charged.toFixed(2)}, delivered is worth ${expected.toFixed(2)}`,
  );
  check(
    'the charge is below the quote, because shots are missing',
    charged < quote.estimate.total,
    `${charged.toFixed(2)} < quote ${quote.estimate.total}`,
  );
  check(
    'the unused hold came back',
    Math.abs(before - (await credits.balance(brand.id)) - charged) < 0.011,
  );

  // ── Continuity: the reference is really handed over ──────────────────────
  //
  // For every shot that chains off an earlier one, if both frames exist, the
  // vendor call for this shot must have carried the earlier frame. Before the
  // fix it routinely did not: the shot started before the earlier frame was
  // made, and read an empty frameUrl.
  //
  // Identity is now held by each character's portrait (lib/queue/identity.ts),
  // with the previous frame only as a fallback — so the reference each shot
  // must carry is its character's portrait when there is one, and the earlier
  // frame otherwise. A frame-failure run is exactly where the fallback matters.
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const portraits = new Map(
    (await db.select().from(characters).where(eq(characters.runId, run.id))).map((c) => [
      c.key,
      c.identityFrameUrl,
    ]),
  );
  const identityOf = (r: (typeof rows)[number]) =>
    (r.characterKey ? portraits.get(r.characterKey) : null) ??
    (r.continuityRef ? byKey.get(r.continuityRef)?.frameUrl : null) ??
    null;
  const chained = rows.filter((r) => r.frameUrl && identityOf(r));
  const handedOver = chained.filter((r) => {
    const refUrl = identityOf(r)!;
    return mockImageCalls.some(
      (c) =>
        (c.prompt === r.framePrompt || c.prompt.endsWith(`

${r.framePrompt}`)) &&
        (c.referenceUrls ?? []).includes(refUrl),
    );
  });
  check(
    'there are character shots to check',
    chained.length > 0,
    `${chained.length} shot(s) carry an identity reference`,
  );
  check(
    'every character shot was given its identity reference',
    handedOver.length === chained.length,
    `${handedOver.length}/${chained.length}`,
  );

  // ── B. Every frame fails ─────────────────────────────────────────────────
  console.log('\n── B. every starter frame fails ──');
  process.env.MOCK_IMAGE_FAIL_RATE = '1';

  const beforeB = await credits.balance(brand.id);
  const b = await startRun(brand.id, `frames-all-fail ${Date.now()}`);
  await executeRun(b.run.id).catch(() => {});

  const [afterB] = await db.select().from(runs).where(eq(runs.id, b.run.id));
  check(
    'with nothing to edit, the run fails',
    afterB.status === 'failed',
    afterB.error ?? afterB.status,
  );
  check(
    'the planner cost was measured and stored',
    afterB.plannerUsd !== null,
    String(afterB.plannerUsd),
  );

  // Charged like any run: for what the vendors billed before it stopped. Here
  // that is the voiceover and the plan — no frame came back, so no frame is
  // billed. It used to be refunded in full, leaving the operator to pay for it.
  const incurred = estimateRun(
    {
      audioSeconds: afterB.audioSeconds ?? 0,
      scriptChars: SCRIPT.length,
      genLengths: [],
      endFrameCount: 0,
      frameOnlyCount: 0,
      plannerUsd: afterB.plannerUsd ?? 0,
    },
    currentPriceSheet(),
  ).total;
  const chargedB = -(await ledgerNet(b.run.id));
  check(
    'it is charged the voiceover and plan the vendors billed, not refunded',
    chargedB > 0 && Math.abs(chargedB - incurred) < 0.011,
    `charged ${chargedB.toFixed(3)}, incurred ${incurred.toFixed(3)}`,
  );
  check(
    'no frame is charged, because none came back',
    Math.abs(beforeB - (await credits.balance(brand.id)) - incurred) < 0.011,
  );

  delete process.env.MOCK_IMAGE_FAIL_RATE;
  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
