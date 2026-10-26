/**
 * Solve for BASE_WPS from a measured synthesis. Run: npm run calibrate -- <seconds>
 *
 * The quote shown before a run is computed from `predictWordTimings`, because
 * the clip count comes from audio that does not exist yet. That prediction was
 * seeded with a guess (2.6 words/sec). This turns a real measurement into the
 * value that would have predicted it exactly.
 *
 * One sample is a better estimate than a guess, not a calibration set — the
 * rate varies by voice and by script. Re-run it as more real audio accumulates.
 */
const SCRIPT = [
  'How does a 47 year old mum of three have more energy at 4pm than her 22 year old daughter?',
  "It's not coffee. She quit two years ago because the afternoon crash got worse, not better.",
  "It's not the gym. She trains twice a week, same as she has for a decade.",
  'What she changed was smaller than all three, and it takes her about four seconds a day.',
].join(' ');

const PAUSE_SENTENCE = 0.28;
const PAUSE_CLAUSE = 0.12;

/** Same shape as prosody.ts, with the rate as a free variable. */
function predict(text: string, speed: number, baseWps: number): number {
  const wps = baseWps * speed;
  let t = 0;
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    t += (0.55 + word.replace(/\W/g, '').length * 0.075) / wps;
    if (/[.!?]["')\]]?$/.test(word)) t += PAUSE_SENTENCE;
    else if (/[,;:—–]["')\]]?$/.test(word)) t += PAUSE_CLAUSE;
  }
  return t;
}

const measured = Number(process.argv[2]);
const speed = Number(process.argv[3] ?? 1.1);
if (!Number.isFinite(measured)) {
  console.error('\nusage: npm run calibrate -- <measured seconds> [speed]\n');
  process.exit(1);
}

let lo = 1.0;
let hi = 8.0;
for (let i = 0; i < 60; i++) {
  const mid = (lo + hi) / 2;
  if (predict(SCRIPT, speed, mid) > measured) lo = mid;
  else hi = mid;
}
const solved = (lo + hi) / 2;

const before = predict(SCRIPT, speed, 2.6);
const after = predict(SCRIPT, speed, solved);
console.log(`\n  measured        ${measured.toFixed(2)}s at speed ${speed}`);
console.log(`  BASE_WPS 2.6 -> ${before.toFixed(2)}s   (${(((before - measured) / measured) * 100).toFixed(1)}% error)`);
console.log(`  BASE_WPS ${solved.toFixed(3)} -> ${after.toFixed(2)}s   (${(((after - measured) / measured) * 100).toFixed(1)}% error)`);
console.log(`\n  set BASE_WPS = ${solved.toFixed(2)} in lib/domain/prosody.ts\n`);
