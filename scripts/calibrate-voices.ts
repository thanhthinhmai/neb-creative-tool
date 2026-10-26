/**
 * Measure the real speaking rate of every wired voice.
 * Run: npm run voices:calibrate            (costs a little quota)
 *      npm run voices:calibrate -- --only house-f2
 *
 * Why this exists: the quote shown before a run is computed from a predicted
 * duration, because the clip count comes from audio that does not exist yet.
 * Two voices measured 25% apart — 3.19 vs 2.55 words/sec — which on a
 * two-minute script is a whole clip either way. A single global rate therefore
 * under-quotes the slow voices, and the settle rule caps the charge at the
 * quote, so the shortfall comes out of margin on every one of those runs.
 *
 * One short line per voice is enough: rate is a property of the voice, not of
 * the script.
 */
import { writeFile } from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { ElevenLabsTTSProvider } from '../lib/providers/elevenlabs';
import { VOICES, isVoiceWired } from '../lib/domain/voices';

const OUT = path.join(process.cwd(), 'lib', 'domain', 'voices.generated.json');

/** Mixed sentence lengths and punctuation, so pauses are represented. */
const LINE =
  'It is not coffee. She quit two years ago because the afternoon crash got worse, not better. ' +
  'What she changed was smaller than that, and it takes about four seconds a day.';

const WORDS = LINE.trim().split(/\s+/).filter(Boolean).length;
const SPEED = 1.0;

/**
 * Samples per voice.
 *
 * One is not enough. Measuring the same voice with the same text twice came
 * back 21% apart — more noise than the difference between two genuinely
 * different voices. The quote is built on this number, so it is averaged, and
 * the per-voice spread is printed: a voice that unstable makes its own average
 * worth distrusting.
 */
const SAMPLES = Number(process.argv[process.argv.indexOf('--samples') + 1]) || 3;

async function main() {
  if (!process.env.ELEVENLABS_API_KEY) {
    console.error('\nELEVENLABS_API_KEY is not set.\n');
    process.exitCode = 1;
    return;
  }
  const onlyIdx = process.argv.indexOf('--only');
  const only = onlyIdx > -1 ? process.argv[onlyIdx + 1] : null;

  const mapping = JSON.parse(fs.readFileSync(OUT, 'utf8')) as Record<
    string,
    { id: string; name?: string; previewUrl?: string; wps?: number }
  >;

  const targets = VOICES.filter(isVoiceWired).filter((v) => !only || v.id === only);
  console.log(`\nmeasuring ${targets.length} voice(s) · ${WORDS} words at ${SPEED}x\n`);

  const tts = new ElevenLabsTTSProvider();
  const rates: number[] = [];

  for (const v of targets) {
    const samples: number[] = [];
    let failure = '';
    for (let i = 0; i < SAMPLES; i++) {
      try {
        const r = await tts.synthesize({ text: LINE, voiceId: v.providerVoiceId, speed: SPEED });
        samples.push(WORDS / r.durationS);
      } catch (err) {
        failure = err instanceof Error ? err.message.slice(0, 70) : String(err);
        break;
      }
    }
    if (samples.length === 0) {
      console.log(`  ${v.name.padEnd(22)} FAILED  ${failure}`);
      continue;
    }
    const wps = +(samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(2);
    const noise = samples.length > 1 ? ((Math.max(...samples) - Math.min(...samples)) / Math.min(...samples)) * 100 : 0;
    rates.push(wps);
    if (mapping[v.id]) mapping[v.id].wps = wps;
    const drift = v.wps ? ` (was ${v.wps})` : '';
    console.log(
      `  ${v.name.padEnd(22)} ${String(wps).padStart(5)} wps  ±${noise.toFixed(0)}% over ${samples.length}${drift}   ${v.providerName ?? ''}`,
    );
  }

  await writeFile(OUT, `${JSON.stringify(mapping, null, 2)}\n`);

  if (rates.length > 1) {
    const lo = Math.min(...rates);
    const hi = Math.max(...rates);
    const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
    console.log(`\n  slowest ${lo}  fastest ${hi}  mean ${mean.toFixed(2)}`);
    console.log(`  spread  ${(((hi - lo) / lo) * 100).toFixed(0)}% — this is why the rate is per voice.`);
    console.log(`\n  Consider BASE_WPS = ${mean.toFixed(2)} in prosody.ts for unmeasured voices.`);
  }
  console.log(`\nwrote ${rates.length} rate(s) to voices.generated.json\n`);
}

main().catch((e) => {
  console.error(`\n${e instanceof Error ? e.message : e}\n`);
  process.exitCode = 1;
});
