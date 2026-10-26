import type { WordTiming } from './types';

/**
 * A deterministic model of how a script will be spoken.
 *
 * This exists to resolve a real tension in the product:
 *
 *   The user must confirm a credit estimate BEFORE any generation starts.
 *   But the number of clips — the dominant cost — is derived from the audio
 *   master's word timestamps, which only exist AFTER the voiceover is
 *   generated and paid for.
 *
 * So the quote is necessarily a prediction. Rather than guess at a clip count
 * with a fudge factor, we predict word timings here and run the SAME segmenter
 * the real pipeline will run. The estimate is then wrong only to the extent
 * this prosody model is wrong, and it fails in a legible way we can measure
 * against real runs and tune.
 *
 * Also used by the mock TTS provider, so dev runs and quotes agree exactly.
 */

/**
 * Fallback words-per-second for a voice we have not measured yet.
 *
 * 3.06 is the mean of all 18 voices, each averaged over 3 real syntheses. It is a
 * fallback and nothing more: they range 2.56 to 3.64 — a 42% spread, far wider
 * than the ±8% noise within one voice — so any single number is wrong for most
 * of them. The per-voice rate is what should be used; run `npm run voices:calibrate`
 * to fill in the rest.
 */
const BASE_WPS = 3.06;

/** Seconds of silence after terminal and mid-sentence punctuation. */
const PAUSE_SENTENCE = 0.28;
const PAUSE_CLAUSE = 0.12;

export function predictWordTimings(text: string, speed: number, voiceWps?: number): WordTiming[] {
  // A measured per-voice rate beats the global default whenever we have one.
  const wps = (voiceWps ?? BASE_WPS) * speed;
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  let t = 0;
  return tokens.map((word) => {
    // Longer words take longer to say; the constant is the floor for short ones.
    const spoken = (0.55 + word.replace(/\W/g, '').length * 0.075) / wps;
    const pause = /[.!?]["')\]]?$/.test(word)
      ? PAUSE_SENTENCE
      : /[,;:—–]["')\]]?$/.test(word)
        ? PAUSE_CLAUSE
        : 0;
    const start = t;
    t += spoken;
    const end = t;
    t += pause;
    return { word, start: +start.toFixed(3), end: +end.toFixed(3) };
  });
}

export function predictSpokenSeconds(text: string, speed: number, voiceWps?: number): number {
  const words = predictWordTimings(text, speed, voiceWps);
  return words.length ? words[words.length - 1].end : 0;
}
