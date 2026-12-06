import GENERATED from './voices.generated.json';
import { predictSpokenSeconds } from './prosody';

/**
 * Voice catalogue.
 *
 * The speed multiplier is chosen HERE, at step 3 of the wizard, and not later —
 * it changes the length of the audio master, which changes the segment count,
 * which changes the price. Anything that alters timing must be locked before
 * the estimate is shown.
 */
export interface Voice {
  id: string;
  name: string;
  gender: 'male' | 'female';
  accent: string;
  descriptor: string;
  /** House voices are our own; the rest come from the TTS provider catalogue. */
  house: boolean;
  providerVoiceId: string;
  /**
   * How to find this slot in the ElevenLabs public Voice Library.
   * Deliberate search terms rather than reusing `descriptor`, because the
   * descriptor is UI copy and the search string is a matching decision.
   */
  library?: { search: string; preferAge?: string };
  /**
   * Measured words-per-second at 1.0x, from real synthesis.
   *
   * Voices differ by far more than expected — two library voices measured 25%
   * apart (3.19 vs 2.55 wps). A single global rate under-predicts the slow ones,
   * which quotes too few clips; the settle rule then caps the charge at the
   * quote and the difference comes out of margin on every such run. Fill these
   * in with `npm run calibrate` as real audio accumulates.
   */
  wps?: number;
  /** The provider's own name for the voice this slot resolved to. */
  providerName?: string;
  /** Hosted sample used by the play button in the picker. */
  previewUrl?: string;
}

export const VOICES: Voice[] = [
  { wps: 3.19, id: 'house-m1', name: 'House - Male 1', gender: 'male', accent: 'American', descriptor: 'vsl', house: true, providerVoiceId: 'TODO_house_m1', library: { search: 'narration confident male' } },
  { id: 'house-m2', name: 'House - Male 2', gender: 'male', accent: 'American', descriptor: 'vsl', house: true, providerVoiceId: 'TODO_house_m2', library: { search: 'commercial male' } },
  { id: 'house-m3', name: 'House - Male 3', gender: 'male', accent: 'American', descriptor: 'vsl', house: true, providerVoiceId: 'TODO_house_m3', library: { search: 'documentary male' } },
  { id: 'house-f1', name: 'House - Female 1', gender: 'female', accent: 'American', descriptor: 'vsl', house: true, providerVoiceId: 'TODO_house_f1', library: { search: 'narration warm female' } },
  { wps: 2.55, id: 'house-f2', name: 'House - Female 2', gender: 'female', accent: 'American', descriptor: 'vsl', house: true, providerVoiceId: 'TODO_house_f2', library: { search: 'commercial female' } },
  { id: 'house-f3', name: 'House - Female 3', gender: 'female', accent: 'American', descriptor: 'vsl', house: true, providerVoiceId: 'TODO_house_f3', library: { search: 'conversational female' } },
  { id: 'house-f4', name: 'House - Female 4', gender: 'female', accent: 'American', descriptor: 'vsl', house: true, providerVoiceId: 'TODO_house_f4', library: { search: 'documentary female' } },
  { id: 'deep-professional', name: 'Deep, professional', gender: 'male', accent: 'American', descriptor: 'authoritative read', house: false, providerVoiceId: 'TODO_deep_pro', library: { search: 'deep authoritative professional' } },
  { id: 'soothing-narrator', name: 'Soothing narrator', gender: 'male', accent: 'American', descriptor: 'calm documentary', house: false, providerVoiceId: 'TODO_soothing', library: { search: 'soothing documentary narration' } },
  { id: 'monotone-tech', name: 'Monotone tech', gender: 'male', accent: 'American', descriptor: 'flat, credible', house: false, providerVoiceId: 'TODO_monotone', library: { search: 'calm monotone technical' } },
  { id: 'soothing-personal', name: 'Soothing, personal', gender: 'female', accent: 'American', descriptor: 'one-to-one', house: false, providerVoiceId: 'TODO_soothing_f', library: { search: 'soft intimate soothing' } },
  { id: 'og-ai-voiceover', name: 'OG AI voiceover', gender: 'male', accent: 'American', descriptor: 'familiar ad read', house: false, providerVoiceId: 'TODO_og_ai', library: { search: 'classic advertisement voiceover' } },
  { id: 'storyteller', name: 'Storyteller', gender: 'male', accent: 'American', descriptor: 'narrative cadence', house: false, providerVoiceId: 'TODO_storyteller', library: { search: 'storyteller narrative' } },
  { id: 'warm-professional', name: 'Warm, professional', gender: 'female', accent: 'American', descriptor: 'trustworthy', house: false, providerVoiceId: 'TODO_warm_pro', library: { search: 'warm professional corporate' } },
  { id: 'warm-grounded', name: 'Warm, grounded', gender: 'female', accent: 'American', descriptor: 'reassuring', house: false, providerVoiceId: 'TODO_warm_grounded', library: { search: 'warm grounded reassuring' } },
  { id: 'young-broadcast', name: 'Young, broadcast', gender: 'female', accent: 'American', descriptor: 'energetic', house: false, providerVoiceId: 'TODO_young', library: { search: 'young energetic broadcast' } },
  { id: 'audiobook', name: 'Audiobook', gender: 'female', accent: 'American', descriptor: 'long-form comfort', house: false, providerVoiceId: 'TODO_audiobook', library: { search: 'audiobook long form' } },
  { id: 'grandpa-story', name: 'Grandpa storyteller', gender: 'male', accent: 'American', descriptor: 'characterful', house: false, providerVoiceId: 'TODO_grandpa', library: { search: 'old man storyteller character', preferAge: 'old' } },
  // Young female creator voices for UGC-style ads, straight from the ElevenLabs
  // Voice Library (picked 2026-10-21). A library voice id synthesises as it is,
  // so these are wired here and not through voices:sync.
  { id: 'ugc-zara', name: 'Zara · UGC', gender: 'female', accent: 'American', descriptor: 'confident', house: false, providerVoiceId: 'jqcCZkN6Knx8BJ5TBdYR', providerName: "Zara - The Warm, Real-World Conversationalist", previewUrl: 'https://storage.googleapis.com/eleven-public-prod/database/user/XKwEw9ihVRMYSZkGwKydUfpES0B3/voices/jqcCZkN6Knx8BJ5TBdYR/JKHbp9CMKBoqcDFfzWIf.mp3' },
  { id: 'ugc-alexandra', name: 'Alexandra · UGC', gender: 'female', accent: 'American', descriptor: 'casual', house: false, providerVoiceId: 'kdmDKE6EkgrWrrykO9Qt', providerName: "Alexandra - Conversational and Natural", previewUrl: 'https://storage.googleapis.com/eleven-public-prod/database/workspace/1df4b21393b74964b03d3690a173eb80/voices/kdmDKE6EkgrWrrykO9Qt/yJT6XwhJHSWv3Pb05OIk.mp3' },
  { id: 'ugc-siren', name: 'Siren · UGC', gender: 'female', accent: 'American', descriptor: 'chill', house: false, providerVoiceId: 'eXpIbVcVbLo8ZJQDlDnl', providerName: "Siren - Natural realistic conversational voice", previewUrl: 'https://storage.googleapis.com/eleven-public-prod/database/workspace/cbfaa74d559547979fa92c07eae49b0f/voices/eXpIbVcVbLo8ZJQDlDnl/nvbKCMRoZnwNqgIhVjJE.mp3' },
  { id: 'ugc-brielle', name: 'Brielle · UGC', gender: 'female', accent: 'American', descriptor: 'chill', house: false, providerVoiceId: '6u6JbqKdaQy89ENzLSju', providerName: "Brielle - Podcast girl extremely natural", previewUrl: 'https://storage.googleapis.com/eleven-public-prod/database/user/UtY8SzQcynWj6pnllKYZlJLRAaI3/voices/6u6JbqKdaQy89ENzLSju/3xgkujlukdHHhcsdsQsY.mp3' },
  { id: 'ugc-hope', name: 'Hope · UGC', gender: 'female', accent: 'American', descriptor: 'casual', house: false, providerVoiceId: 'uYXf8XasLslADfZ2MB4u', providerName: "Hope - Bubbly, Gossipy and Girly", previewUrl: 'https://api.us.elevenlabs.io/v1/voices/uYXf8XasLslADfZ2MB4u/previews/audio?payload=eyJ2b2ljZV9zb3VyY2UiOiJjdXN0b20iLCJ1c2VyX2lkIjoic0Q5MkhuTUhTOVdaTFhLTlRLeG1uQzhYbUozMiIsImZpbGVuYW1lIjoiTTBVVGZORmlnSW5oejhMTWI0REEubXAzIiwidGltZXN0YW1wIjoxNzkyNTY5NjAwMDAwMDAwfQ%3D%3D' },
  { id: 'ugc-anya', name: 'Anya · UGC', gender: 'female', accent: 'American', descriptor: 'casual', house: false, providerVoiceId: 'd3MFdIuCfbAIwiu7jC4a', providerName: "Anya", previewUrl: 'https://storage.googleapis.com/eleven-public-prod/database/workspace/4430550a3eb64c68ba173948661a3b15/voices/d3MFdIuCfbAIwiu7jC4a/0B41hjwD7LUAkQdwtJk4.mp3' },
  { id: 'ugc-lara', name: 'Lara · UGC', gender: 'female', accent: 'American', descriptor: 'casual', house: false, providerVoiceId: 'vChnJZ1Cu89g2XXumPfT', providerName: "Lara - Natural, Relatable & Engaging", previewUrl: 'https://storage.googleapis.com/eleven-public-prod/database/workspace/66d4b7385fb547d4ac4ac9a74e0088a2/voices/vChnJZ1Cu89g2XXumPfT/5XY4H832Mhg0j83oFGRj.mp3' },
  { id: 'ugc-kristen', name: 'Kristen · UGC', gender: 'female', accent: 'American', descriptor: 'casual', house: false, providerVoiceId: 'Awx8TeMHHpDzbm42nIB6', providerName: "Kristen - Friendly and Casual BFF", previewUrl: 'https://storage.googleapis.com/eleven-public-prod/database/user/mpGg3AngxFS9xEFvwpCG52wfRWu1/voices/Awx8TeMHHpDzbm42nIB6/yaYsfpy7A8g1aSv6m02P.mp3' },
  { id: 'ugc-fiona', name: 'Fiona · UGC', gender: 'female', accent: 'American', descriptor: 'chill', house: false, providerVoiceId: 'RXtWW6etvimS8QJ5nhVk', providerName: "Fiona - chill, natural & Real", previewUrl: 'https://storage.googleapis.com/eleven-public-prod/database/user/TrZfil7i0PWs9iI7Z1iTG4X45CS2/voices/RXtWW6etvimS8QJ5nhVk/naQJ4Frep3Yusy2rfEcc.mp3' },
  { id: 'ugc-bella', name: 'Bella · UGC', gender: 'female', accent: 'American', descriptor: 'casual', house: false, providerVoiceId: '4RZ84U1b4WCqpu57LvIq', providerName: "Bella -  Chatty Social Media Influencer", previewUrl: 'https://storage.googleapis.com/eleven-public-prod/database/user/GJdoyaP8TaZz3yZHCWI2JwuCVsv1/voices/4RZ84U1b4WCqpu57LvIq/whyoJZll1TyY1DNXatiI.mp3' },
  { id: 'ugc-ivanna', name: 'Ivanna · UGC', gender: 'female', accent: 'American', descriptor: 'casual', house: false, providerVoiceId: 'yM93hbw8Qtvdma2wCnJG', providerName: "Ivanna - Young, Versatile and Casual", previewUrl: 'https://api.us.elevenlabs.io/v1/voices/yM93hbw8Qtvdma2wCnJG/previews/audio?payload=eyJ2b2ljZV9zb3VyY2UiOiJjdXN0b20iLCJ1c2VyX2lkIjoiUGJLcTJpUjRPSWVoZXJBV2kyeEQzRUxLbGZlMiIsImZpbGVuYW1lIjoib01UbEJITUlPdURMd2NtN0kxdkoubXAzIiwidGltZXN0YW1wIjoxNzkyNTY5NjAwMDAwMDAwfQ%3D%3D' },
  { id: 'ugc-tessa', name: 'Tessa · UGC', gender: 'female', accent: 'American', descriptor: 'upbeat', house: false, providerVoiceId: 'BAdH0bMfq6VleQGLXj38', providerName: "Tessa - Influencer Girl", previewUrl: 'https://api.us.elevenlabs.io/v1/voices/BAdH0bMfq6VleQGLXj38/previews/audio?payload=eyJ2b2ljZV9zb3VyY2UiOiJjdXN0b20iLCJ1c2VyX2lkIjoiTndCSWpTU2FQdllMVVRxMjZnQ1ZrVWpQSVFxMSIsImZpbGVuYW1lIjoiemJTanFvSG1mNjR1RTk3dGt1cDUubXAzIiwidGltZXN0YW1wIjoxNzkyNTY5NjAwMDAwMDAwfQ%3D%3D' },
  { id: 'ugc-kendra', name: 'Kendra · UGC', gender: 'female', accent: 'American', descriptor: 'casual', house: false, providerVoiceId: 'Xkem7o24n3aQyiwIXNeT', providerName: "Kendra", previewUrl: 'https://storage.googleapis.com/eleven-public-prod/database/workspace/1df4b21393b74964b03d3690a173eb80/voices/Xkem7o24n3aQyiwIXNeT/CYv5NPfEE7CqgeD88mVJ.mp3' },
];

/**
 * Only speeds the provider will actually deliver.
 *
 * 1.3x used to be offered here. ElevenLabs rejects it outright — a live call
 * returns 400 invalid_voice_settings — and the adapter quietly clamped to 1.2
 * instead. The quote was therefore computed for a 1.3x read while the audio
 * came back at 1.2x: longer than quoted, more clips than quoted, and the
 * settle rule caps the charge at the quote so the shortfall came out of margin.
 *
 * Verified empirically: 0.9 and 1.2 succeed, 1.3 and 1.5 are rejected.
 */
export const SPEED_OPTIONS = [0.9, 1.0, 1.05, 1.1, 1.15, 1.2] as const;
export type Speed = (typeof SPEED_OPTIONS)[number];
export const RECOMMENDED_SPEED: Speed = 1.1;

/**
 * Rough duration shown in the wizard BEFORE the voiceover exists.
 *
 * Delegates to the same prosody model the quote uses, including this voice's
 * measured rate. It used to carry its own copy of the speaking rate, so the
 * "About 119s for this script" label disagreed with the price on the very next
 * screen — two numbers for the same thing, from two constants.
 */
export function estimateSpokenSeconds(script: string, speed: number, voiceId?: string): number {
  return +predictSpokenSeconds(script, speed, voiceId ? getVoice(voiceId)?.wps : undefined).toFixed(
    1,
  );
}

/**
 * Real ElevenLabs ids, written by `npm run voices:sync`.
 *
 * Kept in a generated file rather than edited into the catalogue above so the
 * catalogue stays a product decision (which voices we offer, how we describe
 * them) and the ids stay an account fact. A voice still on TODO_ fails loudly
 * at synthesis rather than silently substituting another one.
 */
interface SyncedVoice {
  id: string;
  /** The provider's own name, so the picker can show what it actually is. */
  name?: string;
  /** Hosted sample. Without it the play button in the picker does nothing. */
  previewUrl?: string;
  /** Measured words-per-second, from `npm run voices:calibrate`. */
  wps?: number;
}

// Cast through unknown: the file shape changed when preview urls and measured
// rates were added, and an older flat file would otherwise fail to compile.
const SYNCED = GENERATED as unknown as Record<string, SyncedVoice>;
for (const v of VOICES) {
  const s = SYNCED[v.id];
  // A voice wired in the catalogue itself (the UGC library voices) keeps its id.
  if (!s?.id || !v.providerVoiceId.startsWith('TODO_')) continue;
  v.providerVoiceId = s.id;
  if (s.name) v.providerName = s.name;
  if (s.previewUrl) v.previewUrl = s.previewUrl;
  // A measured rate always beats the hand-written default.
  if (s.wps) v.wps = s.wps;
}

export function isVoiceWired(v: Voice): boolean {
  return !v.providerVoiceId.startsWith('TODO_');
}

/** "None": no AI voice reads our lines (the creator's default). Stored as the project's voiceId. */
export const NO_VOICE = 'none';
export const isNoVoice = (id: string | null | undefined): boolean => id === NO_VOICE;

const VOICE_BY_ID = new Map(VOICES.map((v) => [v.id, v]));
export function getVoice(id: string): Voice | undefined {
  return VOICE_BY_ID.get(id);
}
