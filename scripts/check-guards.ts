/**
 * The guards added after the Iowa and Texas clones (2026-12-27), without Flow or Claude:
 * a Flow call that never answers, the cloth-fold warning, and the star mark behind busy cloth.
 *
 *   npm run check:guards
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterStart, FlowStuck, MAYBE_CHARGED, noteStart, openUnlessOver, startsOn, untilGivenUp, withinLimit } from '../lib/browser/flowStuck';
import { run } from '../lib/render/ffmpeg';
import { removeVeoWatermark } from '../lib/render/veoWatermark';
import { clothFold, veoRisks } from '../lib/social/veoRisks';
import omni from '../lib/render/marks/omni.json';

let failed = 0;
const check = (what: string, ok: boolean, seen?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || seen === undefined ? '' : ` — ${JSON.stringify(seen)}`}`);
};
const late: unknown[] = [];
process.on('unhandledRejection', (err) => late.push(err));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const never = () => new Promise<never>(() => {});
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e);

async function stuck() {
  check('an answer in time comes through', (await withinLimit(Promise.resolve(7), 50, 'x')) === 7);
  check('…and a failure in time keeps its own words', (await errorOf(withinLimit(Promise.reject(new Error('own')), 50, 'x')))?.message === 'own');
  const free = await errorOf(withinLimit(never(), 30, 'the reCAPTCHA check'));
  check('no answer before the paid call: free, may be tried again', free instanceof FlowStuck && !free.paid && !MAYBE_CHARGED.test(free.message), free?.message);
  const paid = await errorOf(withinLimit(never(), 30, 'starting it', true));
  check('no answer to the paid call: a person looks first', paid instanceof FlowStuck && paid.paid && MAYBE_CHARGED.test(paid.message), paid?.message);
  check('…and is not Flow’s own failure, which is sent again by itself', !/generation failed/.test(paid?.message ?? ''));

  const page = {}, before = startsOn(page);
  check('a free call that hung before anything was started stays free', afterStart(free, page, before) === free);
  noteStart(page);
  const after = afterStart(free, page, before) as FlowStuck;
  check('…hung after the clip was started, it counts as paid: never made twice', after.paid && MAYBE_CHARGED.test(after.message), after.message);

  let dropped = 0;
  let breakCall: (e: Error) => void = () => {};
  const hung = new Promise<never>((_, reject) => (breakCall = reject));
  const drop = async () => {
    dropped++;
    breakCall(new Error('Target closed'));
  };
  const job = await errorOf(untilGivenUp(hung, { ms: 40, drop }));
  check('a hung job is given up and its connection dropped', job instanceof FlowStuck && dropped === 1, { job: job?.message, dropped });

  const stop = new AbortController();
  setTimeout(() => stop.abort(), 20);
  const from = Date.now();
  const stopped = await errorOf(untilGivenUp(never(), { ms: 60_000, signal: stop.signal, graceMs: 30, drop: async () => void dropped++ }));
  check('a stop reaches a hung job', stopped?.message === 'Cancelled by user' && Date.now() - from < 2000 && dropped === 2, stopped?.message);

  // Stopped while Chrome was still opening: the page comes later, and nothing may be made on it.
  const early = new AbortController();
  let givenUp = false, closed = 0, made = 0;
  const opening = sleep(80).then(() => ({ detach: async () => void closed++ }));
  const lateJob = openUnlessOver(opening, () => givenUp).then(() => void made++);
  setTimeout(() => early.abort(), 5);
  await errorOf(untilGivenUp(lateJob, { ms: 60_000, signal: early.signal, graceMs: 10, drop: async () => void (givenUp = true) }));
  await sleep(120);
  check('a page that opens after the stop is closed, nothing made on it', closed === 1 && made === 0, { closed, made });
  check('…and one that opens in time is used', (await openUnlessOver(Promise.resolve({ detach: async () => {}, n: 3 }), () => false)).n === 3);

  const own = new AbortController();
  const tidy = untilGivenUp(new Promise((_, reject) => own.signal.addEventListener('abort', () => setTimeout(() => reject(new Error('tidy')), 10))), { ms: 60_000, signal: own.signal, graceMs: 500, drop: async () => void dropped++ });
  setTimeout(() => own.abort(), 10);
  check('a job that ends by itself after a stop is left to', (await errorOf(tidy))?.message === 'tidy' && dropped === 2, dropped);
  await sleep(20);
  check('nothing fails with nobody listening', late.length === 0, late.map(String));
}

function folds() {
  for (const yes of [
    'Behind it, the back of the collar slowly curls over toward the camera and closes.',
    'The hand lifts the patch toward the camera, so the fabric folds and the collar rises.',
    'She rolls up her left sleeve.',
    'His fingers fold the collar down.',
    'The hand turns the cuff inside out.',
  ]) check(`a fold: ${yes}`, Boolean(clothFold(yes)));
  for (const no of [
    'The hand slides the lid off, uncovering the folded white jersey.',
    'Then they grip the folded collar and lift the jersey up out of the bag.',
    'The jersey never lifts or flips. Camera: Static camera.',
    'The hand strokes the hem without rolling the fabric.',
    'They pinch and lift a little fold of fabric there.',
    'Camera: a push-in with a slight, slow clockwise roll. The jersey lies still.',
    'One turn only. The jersey turns back toward the camera.',
    'The hand rolls the lint roller up and to the right.',
    'The fabric, folds and number stay the same.',
    'The jersey comes out of the bag in one motion, the fabric unfolding as it rises.',
  ]) check(`no fold: ${no}`, !clothFold(no), clothFold(no));
  const shot = { animationSubject: 'She rolls up her left sleeve.', startS: 0, endS: 2, genLength: 4 };
  check('the warning shows on the shot', veoRisks(shot).some((r) => r.id === 'cloth_fold'));
}

/** Striped cloth, nearly still, behind the corner: it stays in the average and drowns the star’s shape, with the star laid over it or not. */
async function clip(dir: string, star: boolean): Promise<Buffer> {
  const W = 720, H = 1280, box = 200, x0 = W - box, y0 = H - box, frames = 48;
  const raw = Buffer.alloc(box * box * frames);
  for (let f = 0; f < frames; f++)
    for (let y = 0; y < box; y++)
      for (let x = 0; x < box; x++) {
        const s = (y + 0.25 * x + f * 0.02) % 46;
        let v = s < 20 ? 70 + 25 * Math.sin(x * 1.3) : 215 + 12 * Math.sin((x + y) * 0.9);
        const ax = x + x0 - (omni.cx - omni.w / 2), ay = y + y0 - (omni.cy - omni.h / 2);
        if (star && ax >= 0 && ay >= 0 && ax < omni.w && ay < omni.h) {
          const a = omni.alpha[ay * omni.w + ax];
          v = v * (1 - a) + 255 * a;
        }
        raw[(f * box + y) * box + x] = Math.round(v);
      }
  const { writeFile } = await import('node:fs/promises');
  const src = path.join(dir, `${star}.gray`), out = path.join(dir, `${star}.mp4`);
  await writeFile(src, raw);
  await run(['-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${box}x${box}`, '-r', '12', '-i', src, '-vf', `pad=${W}:${H}:${x0}:${y0}:color=gray`, '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', out]);
  return readFile(out);
}

async function stars() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'check-guards-'));
  try {
    const [marked, plain] = await Promise.all([clip(dir, true), clip(dir, false)]);
    const [a, b] = await Promise.all([removeVeoWatermark(marked, 'mp4', 'Omni 1.2 Flash'), removeVeoWatermark(plain, 'mp4', 'Omni 1.2 Flash')]);
    check('a star on striped cloth is taken out', a !== marked);
    check('the same cloth without a star is left alone', b === plain);
    check('…and a cleaned clip is not cleaned twice', (await removeVeoWatermark(a, 'mp4', 'Omni 1.2 Flash')) === a);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

void (async () => {
  folds();
  await Promise.all([stuck(), stars()]);
  console.log(failed ? `\n${failed} failed` : '\nAll good');
  process.exit(failed ? 1 : 0);
})();
