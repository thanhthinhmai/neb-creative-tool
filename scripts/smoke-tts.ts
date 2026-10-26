/**
 * Live ElevenLabs synthesis. Run: npm run smoke:tts   (costs credits)
 *
 * Also answers the question the credit model has been resting on since the
 * beginning: how wrong is `predictWordTimings`? The quote shown before a run
 * is computed from that prediction, and until now there was no real audio to
 * measure it against. This prints the error.
 */
import { stat } from 'node:fs/promises';
import { ElevenLabsTTSProvider } from '../lib/providers/elevenlabs';
import { localPath } from '../lib/storage';
import { VOICES, getVoice, isVoiceWired, RECOMMENDED_SPEED } from '../lib/domain/voices';
import { predictWordTimings } from '../lib/domain/prosody';
import { segmentAudio } from '../lib/domain/segmenter';
import { quoteRun } from '../lib/domain/quote';

const SCRIPT = [
  'How does a 47 year old mum of three have more energy at 4pm than her 22 year old daughter?',
  "It's not coffee. She quit two years ago because the afternoon crash got worse, not better.",
  "It's not the gym. She trains twice a week, same as she has for a decade.",
  'What she changed was smaller than all three, and it takes her about four seconds a day.',
].join(' ');

async function main() {
  if (!process.env.ELEVENLABS_API_KEY) {
    console.error(
      '\nELEVENLABS_API_KEY is not set. Get one at elevenlabs.io/app/settings/api-keys,\n' +
        'put it in .env.local, then run: npm run voices:sync\n',
    );
    process.exitCode = 1;
    return;
  }

  const voice = VOICES.find(isVoiceWired) ?? getVoice('house-f1')!;
  if (!isVoiceWired(voice)) {
    console.error('\nNo voice has a real ElevenLabs id yet. Run: npm run voices:sync\n');
    process.exitCode = 1;
    return;
  }

  console.log(`\nvoice  : ${voice.name} (${voice.providerVoiceId})`);
  console.log(`speed  : ${RECOMMENDED_SPEED}`);
  console.log(`script : ${SCRIPT.split(/\s+/).length} words, ${SCRIPT.length} chars\n`);

  const t0 = Date.now();
  const tts = new ElevenLabsTTSProvider();
  const result = await tts.synthesize({
    text: SCRIPT,
    voiceId: voice.providerVoiceId,
    speed: RECOMMENDED_SPEED,
  });
  console.log(`synthesised in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  // ── The audio ────────────────────────────────────────────────────────────
  const file = localPath(result.audioUrl);
  const size = file ? (await stat(file)).size : 0;
  console.log(`  audio     ${result.audioUrl}  (${(size / 1024).toFixed(0)} KB)`);
  console.log(`  duration  ${result.durationS}s`);
  console.log(`  words     ${result.words.length}`);

  console.log('\n  first eight words with real timings:');
  for (const w of result.words.slice(0, 8)) {
    console.log(`    ${w.start.toFixed(2).padStart(6)}s – ${w.end.toFixed(2).padStart(6)}s  ${w.word}`);
  }

  // ── Prediction vs reality ────────────────────────────────────────────────
  const predicted = predictWordTimings(SCRIPT, RECOMMENDED_SPEED);
  const predictedS = predicted.length ? predicted[predicted.length - 1].end : 0;
  const errorPct = ((predictedS - result.durationS) / result.durationS) * 100;

  console.log('\n── how good was the prediction the quote is built on? ──');
  console.log(`  predicted duration  ${predictedS.toFixed(2)}s`);
  console.log(`  actual duration     ${result.durationS.toFixed(2)}s`);
  console.log(`  error               ${errorPct > 0 ? '+' : ''}${errorPct.toFixed(1)}%`);

  const realPlan = segmentAudio(result.words);
  const predictedPlan = segmentAudio(predicted);
  console.log(`  segments predicted  ${predictedPlan.segments.length}`);
  console.log(`  segments actual     ${realPlan.segments.length}`);

  const quote = quoteRun({ script: SCRIPT, speed: RECOMMENDED_SPEED });
  console.log(`  quoted              ${quote.estimate.total} credits (hold ${quote.hold})`);
  console.log(
    `  ${Math.abs(errorPct) < 15 ? 'Within the 15% hold buffer.' : 'OUTSIDE the hold buffer — tune BASE_WPS in prosody.ts.'}`,
  );

  console.log('\n── the real timeline ──\n');
  for (const s of realPlan.segments) {
    console.log(
      `  ${s.id.padEnd(8)} ${s.startS.toFixed(2).padStart(6)}s–${s.endS.toFixed(2).padEnd(6)}s ` +
        `gen ${s.genLength}s  ${s.text.slice(0, 56)}`,
    );
  }
  console.log('');
}

main().catch((err) => {
  console.error(`\nFAILED: ${err instanceof Error ? err.message : err}\n`);
  process.exitCode = 1;
});
