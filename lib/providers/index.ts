import { createHash } from 'node:crypto';
import { FalImageProvider, FalVideoProvider, FAL_REPLICA_IMAGE_MODEL } from './fal';
import { OpenAIImageProvider } from './openai';
import { throwIfCancelled } from './cancel';
import { GrokVideoProvider } from './grok';
import { FlowKeyVideoProvider } from './flowKey';
import { GeminiVideoProvider } from './gemini';
import { ElevenLabsTTSProvider } from './elevenlabs';
import { ChatGPTImageProvider, FlowImageProvider, FlowVideoProvider, GrokBrowserVideoProvider } from './browser';
import { CodexImageProvider } from './codex';
import { GeminiImageProvider } from './geminiImage';
import { normalizeImageChoice, normalizeVideoChoice, parseChoice } from './catalog';
import type { GenLength, WordTiming } from '../domain/types';
import { workerRestartHint } from '../paths';
import { predictWordTimings } from '../domain/prosody';
import { save, localPath } from '../storage';
import { mockMediaIsReal, makeImage, makeClip } from '../render/placeholder';
import { getSetting } from '../settings/general';
import { withNoCutGuard } from '../domain/motion';

/**
 * Every external media vendor sits behind one of these three interfaces.
 *
 * This is not ceremony. Image and video model pricing and quality move every
 * few weeks, and the whole cost model of this product is downstream of which
 * vendor you are on. You need to swap Kling for Veo for Seedance without
 * touching the orchestrator, and you need to A/B two vendors on the same run
 * to know which is actually better for your styles.
 *
 * The mock implementations are not throwaway: they let the entire pipeline —
 * queue, state machine, credit ledger, UI — run end to end with no API keys
 * and no spend, which is the only sane way to develop the parts that are not
 * about generation.
 */

export interface TTSRequest {
  text: string;
  /**
   * The PROVIDER's voice id, not the catalogue slot id.
   *
   * These are different things and confusing them is silent under the mock —
   * it hashes whatever it is handed — and a 400 under a real provider. Resolve
   * a slot id through `getVoice(id).providerVoiceId` before calling.
   */
  voiceId: string;
  speed: number;
  /** Measured rate for this voice; the mock honours it so dev quotes match. */
  wpsHint?: number;
}

export interface TTSResult {
  audioUrl: string;
  durationS: number;
  /** Word-level timestamps. Everything downstream depends on these. */
  words: WordTiming[];
}

export interface TTSProvider {
  readonly name: string;
  synthesize(req: TTSRequest): Promise<TTSResult>;
}

export interface ImageRequest {
  prompt: string;
  negative?: string;
  aspectRatio: string;
  /** Identity/product reference images, in priority order. */
  referenceUrls?: string[];
  seed?: number;
}

export interface ImageResult {
  imageUrl: string;
}

export interface ImageProvider {
  readonly name: string;
  /** The most reference images one call takes (extra ones are dropped); unknown = 4. */
  readonly maxRefs?: number;
  generate(req: ImageRequest): Promise<ImageResult>;
}

export interface VideoRequest {
  startFrameUrl: string;
  endFrameUrl?: string | null;
  prompt: string;
  lengthS: GenLength;
  aspectRatio: string;
  /** Hold the camera still at the model level (the style's camera mode is "locked"). */
  cameraFixed?: boolean;
  /** Real people's names to keep out of the prompt (a jersey's player): Flow refuses them (promptSafety.ts). */
  avoidNames?: readonly string[];
}

export interface VideoResult {
  videoUrl: string;
  /** What the vendor actually produced; may differ from what we asked for. */
  durationS: number;
}

export interface VideoProvider {
  readonly name: string;
  /**
   * Clip lengths this vendor will actually produce. Vendors disagree — Seedance
   * refuses anything under 4s while our pricing model is fitted to 3/5/8 — so a
   * request may be clamped. Always bill from `VideoResult.durationS`, which is
   * what was generated, not from what was asked for.
   */
  readonly supportedLengths?: readonly number[];
  generate(req: VideoRequest): Promise<VideoResult>;
}

// ── Mocks ────────────────────────────────────────────────────────────────────

function stableHash(input: string): string {
  return createHash('sha1').update(input).digest('hex').slice(0, 12);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Deterministic pseudo-random in [0,1) derived from a string. */
function hashUnit(input: string): number {
  return parseInt(stableHash(input).slice(0, 8), 16) / 0xffffffff;
}

const MOCK_LATENCY = process.env.MOCK_FAST === '1' ? 0 : 1;

export class MockTTSProvider implements TTSProvider {
  readonly name = 'mock-tts';

  async synthesize(req: TTSRequest): Promise<TTSResult> {
    await sleep(120 * MOCK_LATENCY);
    // Same prosody model the quote uses, so dev runs and quotes agree exactly.
    const words: WordTiming[] = predictWordTimings(req.text, req.speed, req.wpsHint);
    return {
      audioUrl: `mock://audio/${stableHash(req.text + req.voiceId + req.speed)}.mp3`,
      durationS: words.length ? words[words.length - 1].end : 0,
      words,
    };
  }
}

/**
 * Every request the mock image provider received, in order. Test-only: it is
 * how e2e proves a continuity reference was actually handed to the vendor,
 * which is otherwise invisible — the mock's output ignores references.
 */
export const mockImageCalls: ImageRequest[] = [];

export class MockImageProvider implements ImageProvider {
  readonly name = 'mock-image';

  /**
   * Frames never fail by default. MOCK_IMAGE_FAIL_RATE (0..1) makes them fail
   * deterministically per prompt, so the frame-failure path — a segment that
   * reaches the editor with no frame at all — can be exercised on purpose.
   */
  async generate(req: ImageRequest): Promise<ImageResult> {
    await sleep(200 * MOCK_LATENCY);
    throwIfCancelled();
    mockImageCalls.push(req);
    // Keyed on the shot's own prompt, not the reference guide in front of it
    // (compose.withReferenceGuide): the guide depends on which references a
    // shot got, and it would reshuffle which shots fail and what the frames
    // say whenever the reference logic changed.
    const body = req.prompt.split('\n\n').pop() ?? req.prompt;
    const failRate = Number(process.env.MOCK_IMAGE_FAIL_RATE ?? 0);
    if (failRate > 0 && hashUnit(`frame:${body}`) < failRate) {
      throw new Error('mock: frame generation failed (simulated vendor error)');
    }
    const key = body + req.aspectRatio;

    // MOCK_MEDIA=real writes an actual PNG, so the renderer and the editor have
    // something to read. A URL scheme cannot be concatenated or displayed.
    if (mockMediaIsReal()) {
      const png = await makeImage({
        seed: key,
        aspectRatio: req.aspectRatio,
        label: body.split(/[.,]/)[0] ?? 'frame',
      });
      const saved = await save({ data: png, ext: 'png', key });
      return { imageUrl: saved.url };
    }
    return { imageUrl: `mock://frame/${stableHash(key)}.png` };
  }
}

export class MockVideoProvider implements VideoProvider {
  readonly name = 'mock-video';

  /**
   * Fails ~1 clip in 12 on purpose. The reference product's own figure is
   * roughly 1 in 10 needing a re-roll, and a pipeline that only ever sees the
   * happy path will not have a working retry, a working needs_review state, or
   * an honest cost model. Make the dev environment as unreliable as production.
   */
  async generate(req: VideoRequest): Promise<VideoResult> {
    await sleep(400 * MOCK_LATENCY);
    throwIfCancelled();
    const roll = hashUnit(req.prompt + req.startFrameUrl + req.lengthS);
    if (roll < 0.08) {
      throw new Error('mock: generation failed (simulated vendor error)');
    }
    const key = req.prompt + req.startFrameUrl + req.lengthS;

    if (mockMediaIsReal()) {
      const framePath = localPath(req.startFrameUrl);
      if (framePath) {
        const { readFile } = await import('node:fs/promises');
        const mp4 = await makeClip({
          image: await readFile(framePath),
          seconds: req.lengthS,
          aspectRatio: req.aspectRatio,
        });
        const saved = await save({ data: mp4, ext: 'mp4', key });
        return { videoUrl: saved.url, durationS: req.lengthS };
      }
      // The starter frame is still a mock:// string — the image provider ran in
      // URL mode. Producing a clip from nothing would hide that mismatch.
      throw new Error(
        'MOCK_MEDIA=real needs a real starter frame, but the image provider returned a mock:// URL. ' + 'Re-run the images stage with MOCK_MEDIA=real set.',
      );
    }

    return { videoUrl: `mock://clip/${stableHash(key)}.mp4`, durationS: req.lengthS };
  }
}

// ── Registry ─────────────────────────────────────────────────────────────────

export interface Providers {
  tts: TTSProvider;
  image: ImageProvider;
  video: VideoProvider;
}

/** The providers, made again when a choice changes on Settings › General (no restart needed). */
let _providers: { key: string; value: Providers } | null = null;
/** Set by a test harness (__setProviders): used as is, whatever the settings say. */
let _pinned: Providers | null = null;

/**
 * Chosen per service, so you can turn one vendor on at a time.
 *
 * Settings › General decides (lib/settings/general.ts), else TTS_PROVIDER /
 * IMAGE_PROVIDER / VIDEO_PROVIDER, else MEDIA_PROVIDERS for all three.
 */
function pick(service: 'TTS' | 'IMAGE' | 'VIDEO'): string {
  return getSetting(`${service}_PROVIDER`);
}

export function providers(): Providers {
  if (_pinned) return _pinned;
  const want = { tts: pick('TTS'), image: pick('IMAGE'), video: pick('VIDEO') };
  const key = `${want.tts}|${want.image}|${want.video}`;
  if (_providers?.key === key) return _providers.value;

  /**
   * A real video vendor needs a real image to animate. The mock image provider
   * hands back `mock://frame/...`, which fal cannot fetch — the run would burn
   * credits and fail on every clip. Catch it here, at startup, with a message
   * that says what to do.
   */
  if (want.video.split(':')[0] !== 'mock' && want.image.split(':')[0] === 'mock') {
    throw new Error(
      `VIDEO_PROVIDER="${want.video}" needs a real IMAGE_PROVIDER — image-to-video ` + `cannot animate a mock:// URL. Set IMAGE_PROVIDER=fal too.`,
    );
  }

  const unknown = (service: string, value: string) =>
    new Error(
      `Unknown ${service} provider "${value}". Supported: mock, fal (image/video), openai (image), flow (image/video), chatgpt (image), codex (image), grok (video), flowapi (video), gemini (image/video), grokweb (video), elevenlabs (tts). ` +
        `Real adapters are never faked — implement one in lib/providers/ and register it here.`,
    );

  let tts: TTSProvider;
  if (want.tts === 'mock') tts = new MockTTSProvider();
  else if (want.tts === 'elevenlabs') tts = new ElevenLabsTTSProvider();
  else throw unknown('TTS', want.tts);

  // A default may name its model (Settings › General): "flow:Nano Banana 3", "flowapi:Veo-3.1".
  const split = (v: string) => ({ vendor: v.split(':')[0], model: v.includes(':') ? v.slice(v.indexOf(':') + 1) : undefined });
  const img = split(want.image);
  const vid = split(want.video);
  let image: ImageProvider;
  let video: VideoProvider;
  if (img.vendor === 'mock') image = new MockImageProvider();
  else if (img.vendor === 'fal') image = new FalImageProvider();
  else if (img.vendor === 'openai') image = new OpenAIImageProvider(img.model);
  else if (img.vendor === 'gemini') image = new GeminiImageProvider(img.model);
  else if (img.vendor === 'flow') image = new FlowImageProvider(img.model);
  else if (img.vendor === 'chatgpt') image = new ChatGPTImageProvider();
  else if (img.vendor === 'codex') image = new CodexImageProvider();
  else throw unknown('image', want.image);

  if (vid.vendor === 'mock') video = new MockVideoProvider();
  else if (vid.vendor === 'fal') video = new FalVideoProvider();
  else if (vid.vendor === 'grok') video = new GrokVideoProvider();
  else if (vid.vendor === 'flowapi') video = new FlowKeyVideoProvider(vid.model);
  else if (vid.vendor === 'gemini') video = new GeminiVideoProvider(vid.model);
  else if (vid.vendor === 'flow') video = new FlowVideoProvider(vid.model);
  else if (vid.vendor === 'grokweb') video = new GrokBrowserVideoProvider();
  else throw unknown('video', want.video);

  _providers = { key, value: { tts, image, video } };
  return _providers.value;
}

/** One provider per choice, made on first use. */
const chosen = new Map<string, ImageProvider | VideoProvider>();
function once<T extends ImageProvider | VideoProvider>(key: string, make: () => T): T {
  if (!chosen.has(key)) chosen.set(key, make());
  return chosen.get(key) as T;
}

/**
 * The image provider for one run. A run may pick its own image model in the
 * wizard (runs.imageProvider, "vendor" or "vendor:model" — see catalog.ts) so
 * two models can be compared side by side on the same brand; without a choice
 * it uses the environment's default.
 */
export function imageProviderFor(choice?: string | null): ImageProvider {
  const { vendor, model } = parseChoice(normalizeImageChoice(choice));
  if (vendor === 'openai') return once(`image:openai:${model}`, () => new OpenAIImageProvider(model ?? undefined));
  if (vendor === 'gemini') return once(`image:gemini:${model}`, () => new GeminiImageProvider(model ?? undefined));
  if (vendor === 'flow') return once(`image:flow:${model}`, () => new FlowImageProvider(model ?? undefined));
  if (vendor === 'chatgpt') return once('image:chatgpt', () => new ChatGPTImageProvider());
  if (vendor === 'codex') return once('image:codex', () => new CodexImageProvider());
  // A choice this process does not know (a worker older than the option) must
  // not quietly draw with another model.
  if (choice && choice !== 'default' && vendor !== 'mock' && vendor !== 'fal')
    throw new Error(`Unknown image model "${choice}" — the worker runs older code: ${workerRestartHint()} so it knows the newer models.`);
  return providers().image;
}

/**
 * The video provider for one run: its own choice in the wizard
 * (runs.videoProvider, e.g. "flow:Veo 3.1 - Lite"), or the environment's.
 */
const noCutWrapped = new WeakMap<VideoProvider, VideoProvider>();

/**
 * Every clip asked for as one continuous take (lib/domain/motion.ts NO_CUT_GUARD), here so the
 * prompts already stored on runs get it too. OFF unless NO_CUT_GUARD=1: tested 2026-12-07 on Rays s6
 * (Flow Veo 3.1 Fast, the same start and end frames and motion): without it 3 of 3 clips turned once
 * and landed clean; with it the one clip made a made-up back ("MEADORS 22") and crossfaded to the end
 * frame on its last frames. It did not save the matched-end pair either (2 of 2 still switched at the end). Mocks are left alone: their output hashes the prompt.
 */
function noCut(base: VideoProvider): VideoProvider {
  if (base.name.startsWith('mock') || process.env.NO_CUT_GUARD !== '1') return base;
  let wrapped = noCutWrapped.get(base);
  if (!wrapped) {
    wrapped = {
      get name() {
        return base.name;
      },
      get supportedLengths() {
        return base.supportedLengths;
      },
      generate: (req) => base.generate({ ...req, prompt: withNoCutGuard(req.prompt, Boolean(req.endFrameUrl)) }),
    };
    noCutWrapped.set(base, wrapped);
  }
  return wrapped;
}

export function videoProviderFor(choice?: string | null): VideoProvider {
  return noCut(videoProviderOf(choice));
}

function videoProviderOf(choice?: string | null): VideoProvider {
  const { vendor, model } = parseChoice(normalizeVideoChoice(choice));
  if (vendor === 'flow') return once(`video:flow:${model}`, () => new FlowVideoProvider(model ?? undefined));
  if (vendor === 'grok') return once('video:grok', () => new GrokVideoProvider());
  if (vendor === 'gemini') return once(`video:gemini:${model}`, () => new GeminiVideoProvider(model ?? undefined));
  if (vendor === 'flowapi') return once(`video:flowapi:${model}`, () => new FlowKeyVideoProvider(model ?? undefined));
  if (vendor === 'grokweb') return once('video:grokweb', () => new GrokBrowserVideoProvider());
  if (vendor === 'fal') return once('video:fal', () => new FalVideoProvider());
  // A choice this process does not know (a worker older than the option) must not quietly use another model.
  if (choice && choice !== 'default' && vendor !== 'mock') throw new Error(`Unknown video model "${choice}" — the worker runs older code: ${workerRestartHint()} so it knows the newer models.`);
  return providers().video;
}

/**
 * How long the clip a run's video model really makes for a requested length:
 * Veo on Flow always makes 8s (a 4s request comes back 8s), Omni rounds up to
 * 4/6/8/10. A copied Social shot is squeezed from that whole clip, so the
 * motion prompt's "played N× faster" must use it — taken from the requested
 * 4s, it told Veo half the real speed-up and the motion came out twice too fast.
 */
export function clipSecondsFor(choice: string | null | undefined, genLength: number): number {
  const lengths = videoProviderFor(choice).supportedLengths;
  if (!lengths?.length) return genLength;
  return lengths.find((l) => l >= genLength) ?? lengths[lengths.length - 1];
}

let _replica: FalImageProvider | null = null;

/**
 * The image model for Social's copied shots. On fal, a stronger edit model
 * than the run's own (see FAL_REPLICA_IMAGE_MODEL), taking the reference frame
 * plus two product photos and room to spare. A run that picked OpenAI, and the
 * mocks, use what they would anyway.
 */
export function replicaImageProviderFor(choice?: string | null): ImageProvider {
  const base = imageProviderFor(choice);
  if (!(base instanceof FalImageProvider)) return base;
  return (_replica ??= new FalImageProvider({ editModel: FAL_REPLICA_IMAGE_MODEL, maxRefs: 4 }));
}

/** Test hook — lets a harness swap providers without touching env. */
export function __setProviders(p: Providers | null): void {
  _pinned = p;
  if (!p) _providers = null;
}
