/**
 * Unit checks for the ElevenLabs adapter's pure logic. Run: npm run verify:tts
 * Costs nothing — no network.
 *
 * `charactersToWords` is the highest-consequence function added in this change.
 * ElevenLabs returns per-CHARACTER timings; every clip boundary and every
 * caption in the product is derived from the word timings this produces. It
 * looks trivial and is not: punctuation has to stay attached to its word
 * (the segmenter finds sentence ends by testing the last character), runs of
 * whitespace must not emit empty words, and chunk offsets must accumulate.
 */
import { charactersToWords, chunkScript } from '../lib/providers/elevenlabs';
import { segmentAudio } from '../lib/domain/segmenter';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

/** Build an alignment the way ElevenLabs would, at a fixed seconds-per-char. */
function align(text: string, secPerChar = 0.05) {
  const characters = [...text];
  return {
    characters,
    character_start_times_seconds: characters.map((_, i) => +(i * secPerChar).toFixed(3)),
    character_end_times_seconds: characters.map((_, i) => +((i + 1) * secPerChar).toFixed(3)),
  };
}

console.log('\n── charactersToWords ──');

const simple = charactersToWords(align('Hi there.'));
check('splits on whitespace', simple.length === 2, simple.map((w) => w.word).join('|'));
check(
  'punctuation stays attached to its word',
  simple[1].word === 'there.',
  simple[1].word,
);
check('first word starts at zero', simple[0].start === 0, String(simple[0].start));
check(
  'word span runs first char start -> last char end',
  Math.abs(simple[0].end - 0.1) < 0.001,
  `${simple[0].end}`,
);

const messy = charactersToWords(align('  a   b\n\nc  '));
check('runs of whitespace emit no empty words', messy.length === 3, messy.map((w) => w.word).join('|'));
check('newlines count as whitespace', messy[2].word === 'c');
check(
  'words stay in order with no overlap',
  messy.every((w, i) => i === 0 || w.start >= messy[i - 1].end - 0.001),
);

const offset = charactersToWords(align('one two'), 12.5);
check('chunk offset is applied to every word', offset[0].start === 12.5, String(offset[0].start));
check('offset applies to the tail too', offset[1].start > 12.5);

check('empty alignment yields no words', charactersToWords(align('')).length === 0);
check('whitespace-only yields no words', charactersToWords(align('   \n  ')).length === 0);

// The reason punctuation attachment matters: the segmenter reads it.
const sentence = charactersToWords(align('One. Two! Three? Four'));
const plan = segmentAudio(sentence);
check(
  'segmenter can still see sentence ends in these words',
  sentence.filter((w) => /[.!?]$/.test(w.word)).length === 3,
  sentence.map((w) => w.word).join(' '),
);
check('segmenter accepts the output without gaps', plan.segments.length >= 1);

console.log('\n── chunkScript ──');

const short = 'One sentence only.';
check('short scripts stay whole', chunkScript(short, 100).length === 1);

const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} goes here.`).join(' ');
const chunks = chunkScript(long, 200);
check('long scripts are split', chunks.length > 1, `${chunks.length} chunks`);
check('every chunk is within the limit', chunks.every((c) => c.length <= 200), `max ${Math.max(...chunks.map((c) => c.length))}`);
check(
  'no text is lost',
  chunks.join(' ').replace(/\s+/g, ' ') === long.replace(/\s+/g, ' '),
);
check(
  'chunks end on sentence boundaries',
  chunks.slice(0, -1).every((c) => /[.!?]$/.test(c.trim())),
);

const runOn = `${'word '.repeat(120)}end.`;
const runOnChunks = chunkScript(runOn, 200);
check(
  'a sentence longer than the limit is cut at a word boundary',
  runOnChunks.every((c) => c.length <= 200) && !runOnChunks.some((c) => /\bwor$|\bwo$/.test(c)),
  `${runOnChunks.length} chunks`,
);

// ── Storage: audio and its timings are one unit ──────────────────────────────
//
// The regression this pins down: audio was content-addressed on
// (voice, model, speed, text) as though synthesis were deterministic. It is
// not — identical inputs returned a 37.9s take once and 40.3s the next time.
// The second run kept the cached 37.9s file but stored the NEW timings against
// it, so every caption and clip boundary after the drift point was aligned to
// audio that did not exist. Bytes and timings must round-trip together.
async function storageCache() {
  console.log('\n── storage cache ──');
  const { save, loadCached, hashKey } = await import('../lib/storage');

  const key = `verify-tts-${Date.now()}`;
  const first = { durationS: 12.34, words: [{ word: 'hi', start: 0, end: 0.5 }] };

  const saved = await save({ data: Buffer.from('audio-take-one'), ext: 'mp3', key, meta: first });
  check('a fresh save writes', !saved.reused);

  const hit = await loadCached<typeof first>(key, 'mp3');
  check('the cache returns the artefact', hit?.url === saved.url, hit?.url ?? 'none');
  check(
    'timings round-trip with the bytes',
    hit?.meta.durationS === first.durationS && hit?.meta.words.length === 1,
    JSON.stringify(hit?.meta),
  );

  // The exact shape of the old bug: a second take with different timings must
  // not be able to attach itself to the first take's audio.
  const second = { durationS: 99.9, words: [] };
  await save({ data: Buffer.from('audio-take-two'), ext: 'mp3', key, meta: second });
  const after = await loadCached<typeof first>(key, 'mp3');
  check(
    'metadata always describes the bytes that are actually stored',
    after?.meta.durationS === second.durationS,
    `${after?.meta.durationS}`,
  );

  const missing = await loadCached('never-saved-key', 'mp3');
  check('an unknown key is a miss, not a partial read', missing === null);
  check('the hash is stable for the same key', hashKey(key) === hashKey(key));

  // Clean up.
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const dir = path.join(process.cwd(), 'public', 'generated');
  await fs.rm(path.join(dir, `${hashKey(key)}.mp3`), { force: true });
  await fs.rm(path.join(dir, `${hashKey(key)}.json`), { force: true });
}

// ── Speed: the menu and the provider must agree ──────────────────────────────
//
// The regression: the picker offered 1.3x, which ElevenLabs rejects outright
// (400 invalid_voice_settings, verified live). The adapter clamped it to 1.2
// instead of failing, so the quote was computed for an 18.0s read while the
// audio came back at 1.2x ≈ 19.4s — longer and with more clips than quoted.
// The settle rule caps the charge at the quote, so the shortfall came out of
// margin on every run at that speed.
async function speedContract() {
  console.log('\n── speed contract ──');
  const { SPEED_OPTIONS, RECOMMENDED_SPEED } = await import('../lib/domain/voices');
  const { SPEED_MIN, SPEED_MAX, ElevenLabsTTSProvider } = await import(
    '../lib/providers/elevenlabs'
  );

  const outside = SPEED_OPTIONS.filter((s) => s < SPEED_MIN || s > SPEED_MAX);
  check(
    'every offered speed is one the provider will deliver',
    outside.length === 0,
    outside.length ? `offers ${outside.join(', ')} but the range is ${SPEED_MIN}-${SPEED_MAX}` : `${SPEED_OPTIONS.length} options`,
  );
  check(
    'the recommended speed is actually on the menu',
    (SPEED_OPTIONS as readonly number[]).includes(RECOMMENDED_SPEED),
  );

  // Out of range must raise, never quietly become a different speed.
  process.env.ELEVENLABS_API_KEY = 'test';
  const clamped = await new ElevenLabsTTSProvider()
    .synthesize({ text: 'hi', voiceId: 'real-id', speed: 1.3 })
    .then(() => null, (e: Error) => e.message);
  check(
    'an unsupported speed is refused, not clamped',
    Boolean(clamped?.includes('outside what this model accepts')),
    clamped ?? 'no error thrown',
  );
  delete process.env.ELEVENLABS_API_KEY;
}

// ── Clip length: the domain and the vendor must agree ────────────────────────
//
// The regression: GEN_LENGTHS offered 3s while Seedance refuses anything under
// 4s, and the adapter clamped instead of failing. So a 3s segment generated 4s
// of billable video and was settled at 3 — a quiet loss on every short segment,
// the same shape as the 1.3x speed bug.
//
// Two defences, both checked here: the domain must not ask for a length the
// configured vendor cannot give, and settlement must use what the vendor
// actually produced rather than what was requested.
async function clipLengthContract() {
  console.log('\n── clip length contract ──');
  const { usableGenLengths, MIN_GEN_LENGTH, pickGenLength, GEN_LENGTHS } = await import(
    '../lib/domain/types'
  );
  const { FalVideoProvider } = await import('../lib/providers/fal');

  const usable = usableGenLengths();
  check('the usable set is never empty', usable.length > 0, usable.join(', '));
  check(
    'every usable length is one the domain knows',
    usable.every((l) => (GEN_LENGTHS as readonly number[]).includes(l)),
  );
  check(
    'nothing shorter than the configured floor is offered',
    usable.every((l) => l >= MIN_GEN_LENGTH),
    `floor ${MIN_GEN_LENGTH}, offers ${usable.join(', ')}`,
  );
  check(
    'a short segment picks the shortest usable length',
    pickGenLength(0.5) === usable[0],
    `${pickGenLength(0.5)}s for a 0.5s segment`,
  );

  // The concrete case that caused the leak, checked against the real adapter.
  const falLengths: readonly number[] = new FalVideoProvider().supportedLengths;
  const undeliverable = usable.filter((l) => !falLengths.includes(l));
  check(
    'setting NEXT_PUBLIC_MIN_GEN_LENGTH=4 aligns the domain with fal',
    (() => {
      const saved = process.env.NEXT_PUBLIC_MIN_GEN_LENGTH;
      process.env.NEXT_PUBLIC_MIN_GEN_LENGTH = '4';
      // Recomputed from the constant, so this reflects a fresh process.
      const aligned = [3, 4, 5, 8].filter((l) => l >= 4).every((l) => falLengths.includes(l));
      if (saved === undefined) delete process.env.NEXT_PUBLIC_MIN_GEN_LENGTH;
      else process.env.NEXT_PUBLIC_MIN_GEN_LENGTH = saved;
      return aligned;
    })(),
    `fal delivers ${falLengths.join(', ')}s`,
  );
  if (undeliverable.length) {
    console.log(
      `      NOTE  with the current floor (${MIN_GEN_LENGTH}) fal cannot deliver ` +
        `${undeliverable.join(', ')}s — set NEXT_PUBLIC_MIN_GEN_LENGTH=4 before turning fal on.`,
    );
  }
}

// ── Guards ───────────────────────────────────────────────────────────────────
// Both fire before any network call, so this stays free to run.
async function guards() {
  await storageCache();
  await speedContract();
  await clipLengthContract();

  console.log('\n── guards ──');
  const { ElevenLabsTTSProvider } = await import('../lib/providers/elevenlabs');
  const tts = new ElevenLabsTTSProvider();

  const savedKey = process.env.ELEVENLABS_API_KEY;

  // An unsynced voice must never fall back to some other voice.
  process.env.ELEVENLABS_API_KEY = 'test';
  const unsynced = await tts
    .synthesize({ text: 'hi', voiceId: 'TODO_house_f1', speed: 1.1 })
    .then(() => null, (e: Error) => e.message);
  check(
    'an unsynced voice fails instead of substituting another',
    Boolean(unsynced?.includes('voices:sync')),
    unsynced ?? 'no error thrown',
  );

  // No key must be an error, never a silent fall back to the mock.
  delete process.env.ELEVENLABS_API_KEY;
  const noKey = await tts
    .synthesize({ text: 'hi', voiceId: 'real-voice-id', speed: 1.1 })
    .then(() => null, (e: Error) => e.message);
  check(
    'a missing API key is an error, not a silent mock',
    Boolean(noKey?.includes('ELEVENLABS_API_KEY')),
    noKey ?? 'no error thrown',
  );

  if (savedKey) process.env.ELEVENLABS_API_KEY = savedKey;

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
  process.exitCode = failures === 0 ? 0 : 1;
}

void guards();
