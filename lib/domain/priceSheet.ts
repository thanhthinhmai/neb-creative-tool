import { claudeModel } from '../anthropic';
import { FAL_IMAGE_MODEL, FAL_IMAGE_EDIT_MODEL, FAL_REPLICA_IMAGE_MODEL, FAL_VIDEO_MODEL, FAL_VIDEO_RESOLUTION } from '../providers/fal';
import { GROK_VIDEO_RESOLUTION } from '../providers/grok';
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

export function currentPriceSheet(): PriceSheet {
  const markup = Number(process.env.PRICE_MARKUP ?? 1);
  if (!Number.isFinite(markup) || markup <= 0) {
    throw new Error(`PRICE_MARKUP must be a positive number, got "${process.env.PRICE_MARKUP}"`);
  }

  const ttsModel = process.env.ELEVENLABS_MODEL ?? 'eleven_multilingual_v2';
  const image = priced(IMAGE_USD, FAL_IMAGE_MODEL, 'image model');
  // A frame with a continuity reference goes to the edit endpoint; both must be
  // priced, and a run is quoted at the dearer of the two.
  const edit = priced(IMAGE_USD, FAL_IMAGE_EDIT_MODEL, 'image edit model');

  return {
    billing: billingEnabled(),
    markup,
    ttsUsdPer1kChars: priced(TTS_USD_PER_1K_CHARS, ttsModel, 'TTS model'),
    imageUsd: Math.max(image, edit),
    replicaImageUsd: priced(IMAGE_USD, FAL_REPLICA_IMAGE_MODEL, 'Social copy image model'),
    videoUsdPerSec:
      getSetting('VIDEO_PROVIDER') === 'grok'
        ? priced(GROK_USD_PER_SEC, GROK_VIDEO_RESOLUTION, 'Grok video resolution')
        : videoUsdPerSecond(FAL_VIDEO_MODEL, FAL_VIDEO_RESOLUTION),
    llm: ratesOf(claudeModel()),
    // Planner: a ~6k-token cached system prompt plus the script in, a scene
    // plan and adaptive thinking out. Replaced by the measured figure at
    // settlement; only sizes the hold.
    plannerEstimateUsd: 0.25,
    // One short rewrite of a prompt pair.
    promptWriteEstimateUsd: 0.05,
    basis: {
      tts: ttsModel,
      image: FAL_IMAGE_MODEL,
      video: `${FAL_VIDEO_MODEL} @ ${FAL_VIDEO_RESOLUTION}`,
      llm: claudeModel(),
    },
  };
}
