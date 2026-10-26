/**
 * End-to-end exercise of the pipeline against mock providers and a mock
 * planner: quote -> hold -> six stages -> settle. Run: npx tsx scripts/e2e.ts
 *
 * Asserts the properties that actually matter in production — that the money
 * balances, that a failed clip does not fail the run, and that the timeline
 * still tiles the audio afterwards.
 */
import { currentPriceSheet } from '../lib/domain/priceSheet';
import { asc, eq } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { runs, segments, creditLedger } from '../lib/db/schema';
import { testBrand } from './_harness';
import * as credits from '../lib/db/credits';
import { quoteRun } from '../lib/domain/quote';
import { estimateRun } from '../lib/domain/pricing';
import { executeRun } from '../lib/queue/orchestrator';
import type { GenLength } from '../lib/domain/types';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { persistRemote, localPath } from '../lib/storage';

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

async function main() {
  // This suite asserts on the ledger, so it charges for its own run regardless
  // of the app default (off — see lib/domain/billing.ts).
  process.env.BILLING = 'on';
  process.env.PLANNER ??= 'mock';
  // Pinned explicitly, not via MEDIA_PROVIDERS: pick() reads the per-service
  // var FIRST, so a TTS_PROVIDER=elevenlabs in .env.local silently made this
  // test call the real API and spend real credits.
  process.env.MEDIA_PROVIDERS = 'mock';
  process.env.TTS_PROVIDER = 'mock';
  process.env.IMAGE_PROVIDER = 'mock';
  process.env.VIDEO_PROVIDER = 'mock';

  const brand = await testBrand();

  const before = await credits.balance(brand.id);
  const quote = quoteRun({ script: SCRIPT, speed: 1.1 });

  console.log(`\nbalance before      ${before} credits`);
  console.log(
    `quote               ${quote.estimate.total} credits ` +
      `(${quote.predicted.segmentCount} clips over ${quote.predicted.audioSeconds}s, ` +
      `${Math.round(quote.predicted.wasteRatio * 100)}% trimmed)`,
  );
  console.log(`hold                ${quote.hold} credits\n`);

  const [run] = await db
    .insert(runs)
    .values({
      brandId: brand.id,
      name: `e2e ${new Date().toISOString().slice(11, 19)}`,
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

  await credits.hold({
    brandId: brand.id,
    amount: quote.hold,
    runId: run.id,
    reason: 'e2e',
  });
  check('hold reduces spendable balance', (await credits.balance(brand.id)) < before);

  const t0 = Date.now();
  await executeRun(run.id);
  const seconds = ((Date.now() - t0) / 1000).toFixed(2);

  const [after] = await db.select().from(runs).where(eq(runs.id, run.id));
  const rows = await db
    .select()
    .from(segments)
    .where(eq(segments.runId, run.id))
    .orderBy(asc(segments.index));

  console.log(`\nfinished in ${seconds}s — status "${after.status}"\n`);
  for (const s of rows) {
    console.log(
      `  ${s.key.padEnd(8)} ${s.startS.toFixed(2).padStart(6)}-${s.endS.toFixed(2).padEnd(6)} ` +
        `gen ${s.genLength}s  ${s.shotType.padEnd(9)} ${s.styleId.padEnd(20)} ` +
        `${(s.continuityRef ?? '-').padEnd(8)} ${s.state}`,
    );
  }

  const ledger = await db
    .select()
    .from(creditLedger)
    .where(eq(creditLedger.runId, run.id));
  const netForRun = ledger.reduce((a, l) => a + l.delta, 0);
  const balanceAfter = await credits.balance(brand.id);

  console.log('\nledger for this run:');
  for (const l of ledger) {
    console.log(`  ${l.kind.padEnd(8)} ${String(l.delta).padStart(8)}  ${l.reason}`);
  }
  console.log(`\nbalance after       ${balanceAfter} credits (charged ${(before - balanceAfter).toFixed(2)})\n`);

  // ── The properties that matter ────────────────────────────────────────────
  check('run reached ready', after.status === 'ready', after.error ?? '');
  check('segments were created', rows.length > 0, `${rows.length} segments`);
  check(
    'every segment has a starter frame',
    rows.every((r) => Boolean(r.frameUrl)),
  );

  const failed = rows.filter((r) => r.state === 'needs_review');
  check(
    'failed clips are flagged, not fatal',
    after.status === 'ready',
    `${failed.length} of ${rows.length} need review`,
  );

  check(
    'timeline tiles the audio with no gaps',
    rows.every((r, i) => i === 0 || Math.abs(r.startS - rows[i - 1].endS) < 0.001),
  );
  check(
    'generation length always covers the segment',
    rows.every((r) => r.genLength >= r.endS - r.startS),
  );

  const chained = rows.filter((r) => r.continuityRef);
  check('continuity chain was built', chained.length > 0, `${chained.length} segments chained`);
  check(
    'continuity always points backwards',
    chained.every((r) => {
      const target = rows.find((x) => x.key === r.continuityRef);
      return target !== undefined && target.index < r.index;
    }),
  );

  const explainers = rows.filter((r) => r.shotType === 'explainer');
  check(
    'auto explainer override resolved to an explainer style',
    explainers.length > 0 && explainers.every((r) => r.styleId !== 'classic-editorial'),
    `${explainers.length} explainer shots`,
  );

  check(
    'style fragment was appended to every frame prompt',
    rows.every((r) => r.framePrompt.length > 80),
  );

  // ── Billing follows the vendor, not the request ───────────────────────────
  //
  // Vendors clamp. Seedance has a 4s floor, so a 3s request comes back as 4s of
  // billable video. Settlement used to read the REQUESTED length off the
  // segment, so every short clip was generated at 4s and charged at 3.
  const withVideo = rows.filter((r) => r.videoUrl);
  check(
    'the vendor-reported length is recorded per segment',
    withVideo.length > 0 && withVideo.every((r) => r.generatedSeconds !== null),
    `${withVideo.filter((r) => r.generatedSeconds !== null).length}/${withVideo.length} recorded`,
  );

  const requested = rows.map((r) => r.genLength as GenLength);
  const clamped = requested.map((l) => (l < 4 ? 4 : l) as GenLength);
  const costRequested = estimateRun({ audioSeconds: after.audioSeconds ?? 0, scriptChars: SCRIPT.length, genLengths: requested, endFrameCount: 0 }, currentPriceSheet()).total;
  const costClamped = estimateRun({ audioSeconds: after.audioSeconds ?? 0, scriptChars: SCRIPT.length, genLengths: clamped, endFrameCount: 0 }, currentPriceSheet()).total;
  check(
    'a vendor floor is visible in the price, not absorbed',
    costClamped >= costRequested,
    requested.includes(3 as GenLength)
      ? `${requested.filter((l) => l === 3).length} clip(s) at 3s would cost ${(costClamped - costRequested).toFixed(2)} more on a 4s-floor vendor`
      : 'no 3s clips in this run',
  );

  check('run was settled, not left holding', ledger.some((l) => l.kind === 'settle'));
  check(
    'charge never exceeds the quoted estimate',
    before - balanceAfter <= quote.estimate.total + 0.001,
    `charged ${(before - balanceAfter).toFixed(2)} vs quote ${quote.estimate.total}`,
  );
  check('ledger nets to the amount charged', Math.abs(netForRun + (before - balanceAfter)) < 0.011);

  // ── Vendor media has to land on our own disk ──────────────────────────────
  //
  // Providers return a URL on the vendor's CDN. Keeping it looks fine — the
  // browser renders it, the editor shows it — and then the renderer, which
  // reads bytes with ffmpeg, cannot open https and silently substitutes a black
  // placeholder for every clip. A real run exported 42 seconds of black with
  // the audio over it, while all nine suites stayed green: the mock providers
  // already write to this disk, so nothing here ever held a remote URL.
  console.log('\n── vendor media is copied onto our disk ──');

  const payload = Buffer.from('not really a jpeg, but bytes are bytes');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'image/jpeg' });
    res.end(payload);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;

  try {
    const stored = await persistRemote(`http://127.0.0.1:${port}/vendor-frame.jpg`, 'jpg');
    check('a vendor URL becomes one of ours', stored.startsWith('/generated/'), stored);
    const onDisk = localPath(stored);
    check('and the bytes are readable from disk', Boolean(onDisk), onDisk ?? 'no path');
    if (onDisk) {
      check('byte for byte', (await readFile(onDisk)).equals(payload));
    }
  } finally {
    server.close();
  }

  check(
    'a URL we already own is left alone',
    (await persistRemote('/generated/x.jpg', 'jpg')) === '/generated/x.jpg',
  );
  check(
    'a mock URL is left alone',
    (await persistRemote('mock://frame/x.png', 'jpg')) === 'mock://frame/x.png',
  );

  // The invariant the run itself must hold, whichever provider produced it.
  const unreadable = rows.filter(
    (r) =>
      (r.frameUrl && !r.frameUrl.startsWith('mock://') && !localPath(r.frameUrl)) ||
      (r.videoUrl && !r.videoUrl.startsWith('mock://') && !localPath(r.videoUrl)),
  );
  check(
    'every clip and frame in the run can be opened locally',
    unreadable.length === 0,
    unreadable.map((r) => r.key).join(', ') || 'all local',
  );

  // ── Billing off: the default for internal use ─────────────────────────────
  //
  // With BILLING off nothing may reach the ledger — not a hold, not a spend,
  // not a refund. A single stray write would leave a balance nobody manages
  // drifting, and a hold would still stand between an employee and a run.
  console.log('\n── billing off ──');
  process.env.BILLING = 'off';
  const rowsBefore = (await db.select().from(creditLedger).where(eq(creditLedger.brandId, brand.id))).length;
  const balanceBefore = await credits.balance(brand.id);

  // A hold and a spend a billion credits over the balance: with billing on,
  // both throw InsufficientCredits. Off, neither may.
  let blocked = '';
  try {
    await credits.hold({ brandId: brand.id, amount: 1e9, runId: run.id, reason: 'billing-off probe' });
    await credits.spend({ brandId: brand.id, amount: 1e9, reason: 'billing-off probe' });
  } catch (e) {
    blocked = e instanceof Error ? e.message : String(e);
  }
  await credits.grant({ brandId: brand.id, amount: 5, reason: 'billing-off probe' });
  await credits.settle({ brandId: brand.id, runId: run.id, actualAmount: 1, reason: 'billing-off probe' });
  await credits.release({ brandId: brand.id, runId: run.id, reason: 'billing-off probe' });

  const rowsAfter = (await db.select().from(creditLedger).where(eq(creditLedger.brandId, brand.id))).length;
  check(
    'a hold and spend far above the balance do not block anything',
    blocked === '',
    blocked || 'neither threw',
  );
  check('no ledger row is written', rowsAfter === rowsBefore, `${rowsBefore} -> ${rowsAfter}`);
  check('the balance does not move', (await credits.balance(brand.id)) === balanceBefore);
  check(
    'the quote still prices the run, marked as not charged',
    (() => {
      const q = quoteRun({ script: SCRIPT, speed: 1.1 });
      return q.billing === false && q.estimate.total > 0;
    })(),
  );

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
