import { claudeModel } from '../anthropic';
import { FAL_IMAGE_MODEL, FAL_IMAGE_EDIT_MODEL, FAL_REPLICA_IMAGE_MODEL, FAL_VIDEO_MODEL, FAL_VIDEO_RESOLUTION } from '../providers/fal';
import { GROK_VIDEO_RESOLUTION } from '../providers/grok';
import { OPENAI_IMAGE_MODEL } from '../providers/openai';
import { GEMINI_IMAGE_MODELS } from '../providers/models';
import { videoProviderFor } from '../providers';
import type { PriceSheet } from './pricing';
import { billingEnabled } from './billing';
import { getSetting } from '../settings/general';

/**
 * The vendors' own list prices, and the one place they live.
 *
 * Built from the CONFIGURED models, never from which provider happens to be
 * active: with mock media turned on in development the pipeline still quotes and
 * charges what the real vendors would bill for the same run. A mock that priced
 * at zero would hide every cost decision until the day a real key went in.
 *
 * An unpriced model throws. Charging $0 for a model nobody priced is how a
 * config change quietly gives generation away, so a missing price has to stop
 * the quote rather than fall through to a default.
 *
 * Sources, checked 2026-09-18:
 *   fal nano-banana, nano-banana/edit  fal.ai model pages, $0.039 per image
 *   fal nano-banana-pro/edit           fal.ai model page, $0.15 per image (1K/2K)
 *   Grok Imagine video                 xAI pricing, $0.05/s at 480p, $0.07/s at 720p
 *   Seedance (fal)                     fal.ai model pages, per 1M video tokens,
 *                                      tokens = height × width × 24 × seconds / 1024
 *   ElevenLabs multilingual v2         elevenlabs.io/pricing/api, $0.10 / 1k chars,
 *                                      same rate on every plan
 *   Claude Opus 5                      Anthropic API, $5 in / $25 out per 1M;
 *                                      cache write 1.25× input, cache read 0.1× input
 */

const IMAGE_USD: Record<string, number> = {
  'fal-ai/nano-banana': 0.039,
  'fal-ai/nano-banana/edit': 0.039,
  'fal-ai/nano-banana-pro/edit': 0.15,
};

/**
 * Grok Imagine video (xAI list price per second of output, by resolution).
 * Through a proxy on a subscription the real cost may be nothing per clip;
 * the list price is what the quote shows, so it is never under-stated.
 */
const GROK_USD_PER_SEC: Record<string, number> = { '480p': 0.05, '720p': 0.07 };

/** USD per 1M video tokens. The adapter always sends generate_audio: false. */
const VIDEO_USD_PER_M_TOKENS: Record<string, number> = {
  'bytedance/seedance-2.0/image-to-video': 14,
  'fal-ai/bytedance/seedance/v1.5/pro/image-to-video': 1.2,
  'fal-ai/bytedance/seedance/v1/pro/fast/image-to-video': 1.0,
};

/** Output pixels for a vertical frame at each tier. Token count is area-based. */
const RESOLUTION_PIXELS: Record<string, number> = {
  '480p': 480 * 854,
  '720p': 720 * 1280,
  '1080p': 1080 * 1920,
};

const TTS_USD_PER_1K_CHARS: Record<string, number> = {
  eleven_multilingual_v2: 0.1,
};

/** Claude, $ per million tokens; cache writes at 1.25× input. The video model in force (Settings › General) is used. */
const CLAUDE_RATES: Record<string, { inputPerM: number; outputPerM: number; cacheWritePerM: number; cacheReadPerM: number }> = {
  'claude-opus-5-5': { inputPerM: 4, outputPerM: 20, cacheWritePerM: 5, cacheReadPerM: 0.2 },
  'claude-sonnet-5-5': { inputPerM: 2, outputPerM: 10, cacheWritePerM: 2.5, cacheReadPerM: 0.1 },
  'claude-haiku-5-5': { inputPerM: 0.1, outputPerM: 0.5, cacheWritePerM: 0.125, cacheReadPerM: 0.01 },
};
const ratesOf = (model: string) => CLAUDE_RATES[model] ?? CLAUDE_RATES['claude-opus-5-5'];

function priced<T>(table: Record<string, T>, key: string, what: string): T {
  const v = table[key];
  if (v === undefined) {
    throw new Error(
      `No price for ${what} "${key}". Add its vendor list price to lib/domain/priceSheet.ts ` +
        'before using it — an unpriced model would otherwise be generated for free.',
    );
  }
  return v;
}

export function videoUsdPerSecond(model: string, resolution: string): number {
  const perM = priced(VIDEO_USD_PER_M_TOKENS, model, 'video model');
  const pixels = priced(RESOLUTION_PIXELS, resolution, 'video resolution');
  return (pixels * 24 * perM) / 1024 / 1_000_000;
}

/** A run's own model choices (runs.imageProvider / videoProvider, "flow:Veo 3.1 - Lite"); null = Settings › General. */
export interface ModelChoices {
  imageProvider?: string | null;
  videoProvider?: string | null;
  /** Claude calls (the planner) go through the Claude plan (lib/claudeCode/structured.ts viaClaudeCode): priced 0. */
  claudePlan?: boolean;
}

/** "flow:Nano Banana" → "flow"; no choice → the default in force. Placeholders price as fal (see the top). */
function vendorOf(choice: string | null | undefined, setting: 'IMAGE_PROVIDER' | 'VIDEO_PROVIDER'): string {
  const raw = choice && choice !== 'default' ? choice : getSetting(setting);
  const vendor = (raw ?? '').split(':')[0];
  return !vendor || vendor === 'mock' ? 'fal' : vendor;
}

/** The model part of a choice ("vendor:model"), the run's own else the default's. */
function modelOfChoice(choice: string | null | undefined, setting: 'IMAGE_PROVIDER' | 'VIDEO_PROVIDER'): string | null {
  const raw = choice && choice !== 'default' ? choice : getSetting(setting);
  return raw && raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : null;
}

/** Image and video vendors that bill a plan the user already pays for, not per item. */
const PLAN_IMAGE = new Set(['flow', 'chatgpt', 'codex']);
const PLAN_VIDEO = new Set(['flow', 'grokweb']);

/**
 * OpenAI gpt-image, one portrait frame (the app asks ~1024×1536) by quality
 * (OPENAI_IMAGE_QUALITY, default medium). Token-billed by OpenAI ($30 per 1M
 * image-output tokens for gpt-image-2.5); per-image figures from third-party
 * price guides, checked 2026-11-20 — OpenAI's own calculator does not cover 2.5.
 */
const OPENAI_IMAGE_USD: Record<string, number> = { low: 0.005, medium: 0.041, high: 0.165, auto: 0.165 };

/** Google's list price per image (≤2K) on the Gemini API; another model is quoted at the dearest. */
const GEMINI_IMAGE_USD: Record<string, number> = { 'gemini-2.5-flash-image': 0.039, 'gemini-3-pro-image-preview': 0.134 };

/**
 * The prices that apply to a run. Pass the run's own models: a run drawn on
 * gpt-image or animated on Flow costs what THOSE bill, not the fal defaults.
 * Plan-billed vendors (Google Flow, ChatGPT, Grok · browser) cost nothing per
 * item: the plan is paid either way, and its limits are what pacing guards.
 */
export function currentPriceSheet(models: ModelChoices = {}): PriceSheet {
  const markup = Number(process.env.PRICE_MARKUP ?? 1);
  if (!Number.isFinite(markup) || markup <= 0) {
    throw new Error(`PRICE_MARKUP must be a positive number, got "${process.env.PRICE_MARKUP}"`);
  }

  const ttsModel = process.env.ELEVENLABS_MODEL ?? 'eleven_multilingual_v2';
  const imageVendor = vendorOf(models.imageProvider, 'IMAGE_PROVIDER');
  const videoVendor = vendorOf(models.videoProvider, 'VIDEO_PROVIDER');

  let imageUsd: number;
  let replicaImageUsd: number;
  let imageBasis: string;
  if (PLAN_IMAGE.has(imageVendor)) {
    imageUsd = replicaImageUsd = 0;
    imageBasis = `${imageVendor} (your plan)`;
  } else if (imageVendor === 'openai') {
    const quality = process.env.OPENAI_IMAGE_QUALITY ?? 'medium';
    imageUsd = replicaImageUsd = priced(OPENAI_IMAGE_USD, quality, 'OpenAI image quality');
    imageBasis = `${modelOfChoice(models.imageProvider, 'IMAGE_PROVIDER') ?? OPENAI_IMAGE_MODEL} (${quality})`;
  } else if (imageVendor === 'gemini') {
    const model = modelOfChoice(models.imageProvider, 'IMAGE_PROVIDER') ?? GEMINI_IMAGE_MODELS[0];
    imageUsd = replicaImageUsd = GEMINI_IMAGE_USD[model] ?? Math.max(...Object.values(GEMINI_IMAGE_USD));
    imageBasis = `${model} (Gemini API)`;
  } else {
    // A frame with a continuity reference goes to the edit endpoint; both must be
    // priced, and a run is quoted at the dearer of the two.
    imageUsd = Math.max(priced(IMAGE_USD, FAL_IMAGE_MODEL, 'image model'), priced(IMAGE_USD, FAL_IMAGE_EDIT_MODEL, 'image edit model'));
    replicaImageUsd = priced(IMAGE_USD, FAL_REPLICA_IMAGE_MODEL, 'Social copy image model');
    imageBasis = FAL_IMAGE_MODEL;
  }

  let videoUsdPerSec: number;
  let videoBasis: string;
  if (PLAN_VIDEO.has(videoVendor)) {
    videoUsdPerSec = 0;
    videoBasis = `${videoVendor} (your plan)`;
  } else if (videoVendor === 'grok') {
    videoUsdPerSec = priced(GROK_USD_PER_SEC, GROK_VIDEO_RESOLUTION, 'Grok video resolution');
    videoBasis = `grok @ ${GROK_VIDEO_RESOLUTION}`;
  } else {
    videoUsdPerSec = videoUsdPerSecond(FAL_VIDEO_MODEL, FAL_VIDEO_RESOLUTION);
    videoBasis = `${FAL_VIDEO_MODEL} @ ${FAL_VIDEO_RESOLUTION}`;
  }
  // A paid model that makes only some lengths bills the next one up (Grok on Seedvis: 8 s asked, 10 s paid).
  let videoLengths: readonly number[] | undefined;
  if (videoUsdPerSec > 0) {
    try {
      videoLengths = videoProviderFor(models.videoProvider).supportedLengths;
    } catch {
      videoLengths = undefined;
    }
  }

  return {
    billing: billingEnabled(),
    markup,
    ttsUsdPer1kChars: priced(TTS_USD_PER_1K_CHARS, ttsModel, 'TTS model'),
    ...(videoLengths?.length ? { videoLengths: [...videoLengths] } : {}),
    imageUsd,
    replicaImageUsd,
    videoUsdPerSec,
    llm: ratesOf(claudeModel()),
    // Planner: a ~6k-token cached system prompt plus the script in, a scene
    // plan and adaptive thinking out. Replaced by the measured figure at
    // settlement; only sizes the hold.
    // On the Claude plan nothing is billed per call.
    plannerEstimateUsd: models.claudePlan ? 0 : 0.25,
    plannerOnPlan: Boolean(models.claudePlan),
    // One short rewrite of a prompt pair.
    promptWriteEstimateUsd: 0.05,
    basis: {
      tts: ttsModel,
      image: imageBasis,
      video: videoBasis,
      llm: models.claudePlan ? `${claudeModel()} (your Claude plan)` : claudeModel(),
    },
  };
}
