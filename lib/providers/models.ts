/**
 * The image and video models each service offers, by name: one list for the run's model
 * picker (catalog.ts) and the defaults on Settings › General (lib/settings/general.ts).
 * No imports, so the settings module can read it without pulling in the providers.
 */

/** Flow's image models, as its model menu names them. */
export const FLOW_IMAGE_MODELS = [
  { model: 'Nano Banana 3', detail: 'newest, best likeness to reference images · ~25s per frame' },
  { model: 'Nano Banana 2.1', detail: 'newer, faster · ~25s per frame' },
  { model: 'Nano Banana 2 Lite', detail: 'fastest, lighter detail' },
];

/**
 * Flow's video models. Credits are Flow's own figures for one 8s clip at 720p;
 * the same figures, as numbers, size the auto-fix's Flow credit limit
 * (lib/providers/flowCredits.ts) — change both together.
 */
/**
 * The Flow video models offered. Veo 3.1 - Fast, Veo 3.1 - Quality and Omni 1.1 Flash left Flow
 * on 2026-12-05: Flow answers DEPRECATED_MODEL_KEY (test 6, 2026-12-18, the auto-fix's fallback
 * was set to Veo 3.1 - Fast and every switch failed). Kept in FLOW_RETIRED_VIDEO_MODELS so old
 * runs still name them; no longer offered.
 */
export const FLOW_VIDEO_MODELS = [
  { model: 'Veo 3.1 - Lite', detail: 'start + end frame · 8s clips · ~10 AI credits each' },
  { model: 'Omni 1.2 Flash', detail: 'newest · start + end frame · 4/6/8/10s clips · ~3 AI credits per second' },
];
export const FLOW_RETIRED_VIDEO_MODELS = ['Veo 3.1 - Fast', 'Veo 3.1 - Quality', 'Omni 1.1 Flash'];

const list = (v: string) =>
  v
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

/** Google Flow API (by key): FLOW_API_VIDEO_MODELS (comma-separated, the service's own names). */
export const FLOW_API_VIDEO_MODELS = list(process.env.FLOW_API_VIDEO_MODELS || 'Veo-3.1,Omni-Flash-1.2');

/** Gemini API (Veo): GEMINI_VEO_MODELS (comma-separated, Google's model ids). */
export const GEMINI_VEO_MODELS = list(process.env.GEMINI_VEO_MODELS || 'veo-3.1-fast-generate-preview,veo-3.1-generate-preview');

/**
 * Google's own image models (Nano Banana) through a Gemini API key on Google's server:
 * GEMINI_IMAGE_MODELS (comma-separated, Google's model ids; the first is the default).
 */
export const GEMINI_IMAGE_MODELS = list(process.env.GEMINI_IMAGE_MODELS || 'gemini-3-pro-image-preview,gemini-2.5-flash-image');

/**
 * OpenAI image models offered by name (OPENAI_IMAGE_MODELS, comma-separated); OPENAI_IMAGE_MODEL,
 * the default, is always offered first.
 */
export const OPENAI_IMAGE_MODELS = [
  ...new Set([process.env.OPENAI_IMAGE_MODEL ?? 'gpt-image-2.5-sunburst', ...list(process.env.OPENAI_IMAGE_MODELS || 'gpt-image-2.5-sunburst,gpt-image-2.5-flare,gpt-image-1-mini')]),
];
