import type { TTSProvider, TTSRequest, TTSResult } from './index';
import type { WordTiming } from '../domain/types';
import { save, loadCached } from '../storage';
import { keyedFetch } from '../keys';
import { voiceFetch as voiceFetchRaw } from '../voice/accountVoices';

/**
 * ElevenLabs text-to-speech.
 *
 * This is the most important adapter in the system. The audio master is the
 * single source of truth for every clip boundary and every caption, and until
 * now it came from `predictWordTimings()` — a model of how a script *would*
 * be spoken. Everything downstream was therefore aligned to a guess.
 *
 * API shape verified against the docs:
 *   POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/with-timestamps
 *   header: xi-api-key
 *   -> { audio_base64, alignment: { characters[],
 *                                   character_start_times_seconds[],
 *                                   character_end_times_seconds[] } }
 *
 * Note the timestamps are per CHARACTER, not per word. Turning them into words
 * is this file's real job — see charactersToWords.
 */

const API = 'https://api.elevenlabs.io/v1';

/**
 * `speed` lives in voice_settings and is NOT supported on eleven_v3, so the
 * default stays on a v2 model. The wizard lets the user pick 0.9-1.3 and that
 * choice changes the audio length, hence the segment count, hence the price —
 * dropping it silently would make every quote wrong.
 */
export const DEFAULT_MODEL = 'eleven_multilingual_v2';
/**
 * Verified by calling the API: 0.9 and 1.2 are accepted, 1.3 and 1.5 come back
 * 400 invalid_voice_settings. The docs' "0.25-4.0 for the REST API" does not
 * hold for this endpoint and model.
 */
export const SPEED_MIN = 0.7;
export const SPEED_MAX = 1.2;

/**
 * Chunk long scripts. A 2-minute VSL is ~2,000 characters and fits in one
 * request; a 4-minute one may not, and per-model limits differ. Rather than
 * encode a limit that may be wrong, split conservatively at sentence
 * boundaries and stitch — with `previous_text` / `next_text` so prosody carries
 * across the seam instead of resetting mid-paragraph.
 */
const CHUNK_CHARS = Number(process.env.ELEVENLABS_CHUNK_CHARS ?? 2500);

export class ElevenLabsError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ElevenLabsError';
  }
}

/** A request with the ElevenLabs keys: the next key when one is refused or out of quota. */
async function elFetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
  try {
    const { res } = await keyedFetch('ELEVENLABS_API_KEY', (k, f) =>
      f(url, { ...init, headers: { ...(init.headers as Record<string, string>), 'xi-api-key': k } }),
    );
    return res;
  } catch (err) {
    throw new ElevenLabsError(err instanceof Error ? err.message : String(err));
  }
}

/** A read with a voice over the keys (each key uses its own copy of the voice); errors as ElevenLabsError. */
async function voiceFetch(voiceId: string, url: (id: string) => string, init: RequestInit): Promise<Response> {
  try {
    return await voiceFetchRaw(voiceId, url, init);
  } catch (err) {
    throw new ElevenLabsError(err instanceof Error ? err.message : String(err));
  }
}

interface Alignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

interface WithTimestampsResponse {
  audio_base64?: string;
  alignment?: Alignment;
  normalized_alignment?: Alignment;
}

/**
 * Character timings -> word timings.
 *
 * Everything downstream depends on this being right, and it is the kind of
 * function that looks trivial and is not: punctuation must stay attached to its
 * word (the segmenter detects sentence ends by looking for `.` `!` `?` on the
 * last character of a word), runs of whitespace must not emit empty words, and
 * a word's span is the start of its first character to the end of its last.
 *
 * Uses `alignment`, not `normalized_alignment`: alignment maps to the ORIGINAL
 * characters the user typed, which is what the captions display and what the
 * segmenter splits. normalized_alignment maps to the expanded spoken form
 * ("47" -> "forty seven") and would desynchronise both.
 */
export function charactersToWords(alignment: Alignment, offsetS = 0): WordTiming[] {
  const { characters, character_start_times_seconds: starts, character_end_times_seconds: ends } = alignment;

  const words: WordTiming[] = [];
  let buffer = '';
  let start = 0;
  let end = 0;

  const flush = () => {
    if (!buffer.trim()) {
      buffer = '';
      return;
    }
    words.push({
      word: buffer,
      start: +(start + offsetS).toFixed(3),
      end: +(end + offsetS).toFixed(3),
    });
    buffer = '';
  };

  for (let i = 0; i < characters.length; i++) {
    const ch = characters[i];
    if (/\s/.test(ch)) {
      flush();
      continue;
    }
    if (!buffer) start = starts[i] ?? end;
    buffer += ch;
    end = ends[i] ?? starts[i] ?? end;
  }
  flush();

  return words;
}

/** Split into chunks that end on sentence boundaries wherever possible. */
export function chunkScript(text: string, maxChars = CHUNK_CHARS): string[] {
  const clean = text.trim();
  if (clean.length <= maxChars) return [clean];

  // Keep the terminator with its sentence.
  const sentences = clean.match(/[^.!?]+[.!?]*\s*/g) ?? [clean];
  const chunks: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if (current && current.length + sentence.length > maxChars) {
      chunks.push(current.trim());
      current = '';
    }
    // A single sentence longer than the limit has to be cut somewhere; take
    // the word boundary nearest the limit rather than mid-word.
    if (sentence.length > maxChars) {
      let rest = sentence;
      while (rest.length > maxChars) {
        const cut = rest.lastIndexOf(' ', maxChars);
        chunks.push(rest.slice(0, cut > 0 ? cut : maxChars).trim());
        rest = rest.slice(cut > 0 ? cut : maxChars);
      }
      current = rest;
      continue;
    }
    current += sentence;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

export class ElevenLabsTTSProvider implements TTSProvider {
  readonly name = `elevenlabs:${process.env.ELEVENLABS_MODEL ?? DEFAULT_MODEL}`;

  async synthesize(req: TTSRequest): Promise<TTSResult> {
    if (!req.voiceId || req.voiceId.startsWith('TODO_')) {
      throw new ElevenLabsError(`Voice "${req.voiceId}" has no ElevenLabs id yet. Run: npm run voices:sync`);
    }

    const model = process.env.ELEVENLABS_MODEL ?? DEFAULT_MODEL;
    // Deliberately NOT clamped. Clamping silently produces audio at a different
    // speed from the one the quote was computed for, which mis-sizes the whole
    // timeline. Better to refuse than to deliver something else.
    const speed = req.speed;
    if (speed < SPEED_MIN || speed > SPEED_MAX) {
      throw new ElevenLabsError(
        `Speed ${speed} is outside what this model accepts (${SPEED_MIN}-${SPEED_MAX}). ` + `Clamping it would desynchronise the quote from the audio.`,
      );
    }
    const cacheKey = `${req.voiceId}|${model}|${speed}|${req.text}`;

    // Return the whole previous result, audio and timings together, rather than
    // re-synthesising. Synthesis is NOT deterministic: identical inputs came
    // back 37.9s once and 40.3s the next time. Re-running and then reusing the
    // cached bytes stored the new timings against the old audio, which silently
    // desynchronised every caption and clip boundary after the drift point —
    // and paid the vendor a second time to do it.
    const cached = await loadCached<{ durationS: number; words: WordTiming[] }>(cacheKey, 'mp3');
    if (cached) {
      return { audioUrl: cached.url, durationS: cached.meta.durationS, words: cached.meta.words };
    }

    const chunks = chunkScript(req.text);

    const buffers: Buffer[] = [];
    const words: WordTiming[] = [];
    let offset = 0;

    for (let i = 0; i < chunks.length; i++) {
      // Each ElevenLabs key reads with its own copy of the voice (lib/voice/accountVoices.ts).
      const voiceId = req.voiceId;
      const res = await voiceFetch(voiceId, (id) => `${API}/text-to-speech/${id}/with-timestamps`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: chunks[i],
          model_id: model,
          output_format: 'mp3_44100_128',
          voice_settings: { speed, stability: 0.5, similarity_boost: 0.75 },
          // Prosody continuity across the seam — without these each chunk
          // restarts as if it were the opening line.
          previous_text: i > 0 ? chunks[i - 1] : undefined,
          next_text: i < chunks.length - 1 ? chunks[i + 1] : undefined,
        }),
      });

      if (!res.ok) {
        const detail = (await res.text()).slice(0, 400);
        throw new ElevenLabsError(`ElevenLabs ${res.status}: ${detail}`, res.status);
      }

      const body = (await res.json()) as WithTimestampsResponse;
      if (!body.audio_base64) throw new ElevenLabsError('ElevenLabs returned no audio');
      if (!body.alignment) {
        throw new ElevenLabsError(
          'ElevenLabs returned no alignment. Word timings are not optional here — every clip ' + 'boundary and every caption is derived from them.',
        );
      }

      const chunkWords = charactersToWords(body.alignment, offset);
      words.push(...chunkWords);
      buffers.push(Buffer.from(body.audio_base64, 'base64'));
      offset = chunkWords.length ? chunkWords[chunkWords.length - 1].end : offset;
    }

    // Frame-level MP3 concatenation. Same encoder and parameters for every
    // chunk, so players handle it, but it is not sample-exact — once ffmpeg is
    // wired up it should do this join properly.
    const audio = Buffer.concat(buffers);
    const durationS = words.length ? words[words.length - 1].end : 0;
    const saved = await save({
      data: audio,
      ext: 'mp3',
      key: cacheKey,
      // Timings travel with the bytes. They describe THIS take and no other.
      meta: { durationS, words },
    });

    return { audioUrl: saved.url, durationS, words };
  }
}

// ── Voice catalogue ──────────────────────────────────────────────────────────

export interface RemoteVoice {
  voice_id: string;
  name: string;
  category?: string;
  labels?: Record<string, string>;
  preview_url?: string;
  description?: string;
}

/** GET /v2/voices — used by `npm run voices:sync` to fill in real ids. */
export async function listVoices(pageSize = 100): Promise<RemoteVoice[]> {
  const out: RemoteVoice[] = [];
  let token: string | undefined;

  do {
    const url = new URL(`https://api.elevenlabs.io/v2/voices`);
    url.searchParams.set('page_size', String(pageSize));
    if (token) url.searchParams.set('next_page_token', token);

    const res = await elFetch(url);
    if (!res.ok) {
      throw new ElevenLabsError(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
    const body = (await res.json()) as {
      voices?: RemoteVoice[];
      has_more?: boolean;
      next_page_token?: string;
    };
    out.push(...(body.voices ?? []));
    token = body.has_more ? body.next_page_token : undefined;
  } while (token);

  return out;
}

// ── Public Voice Library ─────────────────────────────────────────────────────
//
// GET /v2/voices only returns voices already in YOUR account, which on a fresh
// account is a handful of defaults. The voices a product like this actually
// ships — "Male · American · Deep, professional" and so on — come from the
// public library: you search it, then copy the ones you want into your account.
// That copy step is what gives them an id you can synthesise with.

export interface LibraryVoice {
  voice_id: string;
  public_owner_id: string;
  name: string;
  description?: string;
  preview_url?: string;
  accent?: string;
  gender?: string;
  age?: string;
  use_case?: string;
  category?: string;
}

/** GET /v1/shared-voices — browse the public library. */
export async function searchLibrary(params: {
  gender?: string;
  accent?: string;
  search?: string;
  pageSize?: number;
  /** cloned_by_count is the closest thing to a quality signal. */
  sort?: 'created_date' | 'usage_character_count_1y' | 'trending' | 'cloned_by_count';
}): Promise<LibraryVoice[]> {
  const url = new URL('https://api.elevenlabs.io/v1/shared-voices');
  url.searchParams.set('page_size', String(params.pageSize ?? 20));
  url.searchParams.set('sort', params.sort ?? 'cloned_by_count');
  if (params.gender) url.searchParams.set('gender', params.gender);
  if (params.accent) url.searchParams.set('accent', params.accent);
  if (params.search) url.searchParams.set('search', params.search);

  const res = await elFetch(url);
  if (!res.ok) {
    throw new ElevenLabsError(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
  }
  const body = (await res.json()) as { voices?: LibraryVoice[] };
  return body.voices ?? [];
}

/**
 * POST /v1/voices/add/{public_user_id}/{voice_id} — copy a library voice into
 * your account. Returns YOUR new voice id, which is the one to synthesise with;
 * the library id will not work.
 */
export async function addLibraryVoice(args: { publicOwnerId: string; voiceId: string; newName: string }): Promise<string> {
  const res = await elFetch(`https://api.elevenlabs.io/v1/voices/add/${args.publicOwnerId}/${args.voiceId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ new_name: args.newName }),
  });
  if (!res.ok) {
    throw new ElevenLabsError(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
  }
  const body = (await res.json()) as { voice_id?: string };
  if (!body.voice_id) throw new ElevenLabsError('Add-voice returned no voice_id');
  return body.voice_id;
}
