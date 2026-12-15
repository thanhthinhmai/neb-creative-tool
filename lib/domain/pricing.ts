import { type GenLength } from './types';

/**
 * Credit model: what the vendors charge, times a markup.
 *
 * 1 credit = 1 USD of vendor cost at markup 1.0. Every figure here is
 * `vendor price × markup`, so raising prices later is one number
 * (PRICE_MARKUP), not a re-fit of the whole model.
 *
 * This replaced a model FITTED to four credit figures read off the reference
 * product's UI (2.02 / 2.25 / 2.84 / 11.13). That model reproduced their prices,
 * which is not the same thing as covering our costs: it had a 4× batch discount
 * baked in and bore no relation to what fal or ElevenLabs actually invoice.
 *
 * The unit prices themselves live in a PriceSheet, built on the server from the
 * configured vendor models (see priceSheet.ts). These functions stay pure so the
 * editor can price an operation in the browser from the same sheet the server
 * charges from — one source, so the number on the button is the number billed.
 */

export interface LlmRates {
  /** USD per 1M tokens. */
  inputPerM: number;
  outputPerM: number;
  cacheWritePerM: number;
  cacheReadPerM: number;
}

export interface PriceSheet {
  /**
   * Whether these figures are CHARGED. Off for internal use: the same numbers
   * are then shown as an estimate of what the vendors will bill the company.
   */
  billing: boolean;
  /** Multiplier over vendor cost. 1 = charge exactly what the vendors charge. */
  markup: number;
  /** Text-to-speech, USD per 1,000 characters of script sent. */
  ttsUsdPer1kChars: number;
  /** One generated still (starter frame, end frame, or edit). */
  imageUsd: number;
  /** One frame of a Social copied shot, drawn by the stronger edit model. Absent = imageUsd. */
  replicaImageUsd?: number;
  /** One second of GENERATED video at the configured model and resolution. */
  videoUsdPerSec: number;
  /**
   * The clip lengths the video model really makes (Grok on Seedvis: 6/10/15 s).
   * A request is made, and billed, at the next one up: 8 s asked = 10 s paid.
   * Absent = made as asked.
   */
  videoLengths?: readonly number[];
  /** The LLM that plans runs and rewrites prompts. */
  llm: LlmRates;
  /**
   * Quote-time guesses for the LLM calls, whose real cost is only known from
   * `usage` afterwards. A run SETTLES on the measured figure; these only size
   * the hold and the upfront charge of an editor operation.
   */
  plannerEstimateUsd: number;
  /** The planner runs on the Claude plan (estimate 0, shown as such). */
  plannerOnPlan?: boolean;
  promptWriteEstimateUsd: number;
  /** What the sheet was built from, so a quote can say what it priced. */
  basis: { tts: string; image: string; video: string; llm: string };
}

/**
 * How a cost reads on screen. With billing on it is a charge in credits; with
 * it off nobody is charged, so it is shown as what it really is — an estimate of
 * the vendor bill, in dollars (1 credit = $1 at markup 1).
 */
export function costLabel(amount: number, billing: boolean): string {
  return billing ? `${amount} Production Credits` : `~$${amount.toFixed(2)}`;
}

export interface CreditLine {
  key: string;
  label: string;
  detail: string;
  credits: number;
}

export interface CreditEstimate {
  lines: CreditLine[];
  total: number;
}

/** Three decimals: a single frame is $0.039, and cents would round it to $0.04. */
function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function sum(lines: CreditLine[]): CreditEstimate {
  return { lines, total: round(lines.reduce((a, l) => a + l.credits, 0)) };
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

/** Measured cost of one LLM call, from the usage block it returned. */
export function llmUsd(usage: LlmUsage, rates: LlmRates): number {
  return (
    (usage.inputTokens * rates.inputPerM +
      usage.outputTokens * rates.outputPerM +
      usage.cacheCreationTokens * rates.cacheWritePerM +
      usage.cacheReadTokens * rates.cacheReadPerM) /
    1_000_000
  );
}

// ── Batch: a whole Script -> Ads run ────────────────────────────────────────

export interface RunCostInput {
  /** Duration of the audio master, seconds. Shown only — TTS bills characters. */
  audioSeconds: number;
  /** Characters of script sent to TTS. This is what ElevenLabs bills on. */
  scriptChars: number;
  /** Seconds of video billed per delivered clip (the vendor's figure, not ours). */
  genLengths: GenLength[];
  /** End frames generated for motion control. */
  endFrameCount: number;
  /**
   * Starter frames delivered WITHOUT a clip — the video failed. The vendor
   * billed the frame and the user keeps it, so it is charged as a frame, never
   * as video seconds. Only ever non-zero at settlement.
   */
  frameOnlyCount?: number;
  /** Measured planner cost. Absent at quote time, when the estimate is used. */
  plannerUsd?: number | null;
}

/**
 * The seconds a video model really makes, and bills, for a requested length:
 * the next of its lengths up, else its longest (lib/providers clipSecondsFor
 * does the same when it asks). No lengths = as asked.
 */
export function madeSeconds(genLength: number, lengths?: readonly number[]): number {
  if (!lengths?.length) return genLength;
  const sorted = [...lengths].sort((a, b) => a - b);
  return sorted.find((l) => l >= genLength) ?? sorted[sorted.length - 1];
}

export function estimateRun(input: RunCostInput, prices: PriceSheet): CreditEstimate {
  const m = prices.markup;
  const clips = input.genLengths.length;
  const genSeconds = input.genLengths.reduce((a, b) => a + madeSeconds(b, prices.videoLengths), 0);
  const frameOnly = input.frameOnlyCount ?? 0;
  const frames = clips + input.endFrameCount + frameOnly;
  const measured = input.plannerUsd != null;

  return sum([
    {
      key: 'voiceover',
      label: 'Voiceover',
      detail: `${input.scriptChars} chars · ${input.audioSeconds.toFixed(1)}s master`,
      credits: round((input.scriptChars / 1000) * prices.ttsUsdPer1kChars * m),
    },
    {
      key: 'planning',
      label: 'Planning',
      detail: prices.plannerOnPlan && !input.plannerUsd ? 'scene plan · on your Claude plan' : measured ? 'scene plan · measured' : 'scene plan · estimate',
      credits: round((measured ? input.plannerUsd! : prices.plannerEstimateUsd) * m),
    },
    {
      key: 'frames',
      label: 'Frames',
      detail:
        `${clips + frameOnly} starter` +
        (input.endFrameCount ? ` + ${input.endFrameCount} end` : '') +
        ` × $${prices.imageUsd}`,
      credits: round(frames * prices.imageUsd * m),
    },
    {
      key: 'videos',
      label: 'Videos',
      detail: `${clips} clips · ${genSeconds}s generated`,
      credits: round(genSeconds * prices.videoUsdPerSec * m),
    },
  ]);
}

// ── Single operations, from inside the editor ───────────────────────────────

/**
 * The four rungs of the regenerate ladder, cheapest first.
 * This ordering is the point: most bad clips are bad ANIMATION over a perfectly
 * good frame, and re-rolling only the video is both cheaper and likelier to
 * succeed than starting over.
 */
export type RegenMode =
  | 'video_only' // keep the starter frame, new animation take
  | 'frame_and_video' // new starter frame, same prompts
  | 'edit_prompts' // human rewrites the prompts, then re-roll
  | 'fix_with_ai'; // describe the problem, AI rewrites the prompts, then re-roll

export const REGEN_MODES: {
  mode: RegenMode;
  label: string;
  detail: string;
  /** true when the credit figure is an upper bound (prompt authoring may be skipped) */
  upperBound: boolean;
}[] = [
  {
    mode: 'video_only',
    label: 'Video only — same starter frame, new roll',
    detail: 'Keep the starter frame, generate a new animation take. Same prompts, new roll.',
    upperBound: false,
  },
  {
    mode: 'frame_and_video',
    label: 'Frame + video — new frame, same prompts',
    detail: 'Regenerate the starter frame first, then the video. Same prompts.',
    upperBound: false,
  },
  {
    mode: 'edit_prompts',
    label: 'Edit prompts',
    detail: 'Tweak the frame / animation prompts yourself, then re-roll.',
    upperBound: false,
  },
  {
    mode: 'fix_with_ai',
    label: 'Fix with AI',
    detail: 'Tell it what is wrong in plain words — AI rewrites the prompts, then re-rolls.',
    upperBound: true,
  },
];

/**
 * A copied shot (Social, segments.sceneUrl) is drawn by the dearer edit model,
 * and its end frame is redrawn with it — priced at the cheap model's rate a
 * redraw was quoted at a quarter of what it cost.
 */
export interface FrameKind {
  copied?: boolean;
  needsEndFrame?: boolean;
}

/**
 * Image calls for a copied shot's end frame: drawn from the reference's last frame, then
 * matched to the start frame (lib/social/replica.ts matchEndToStart, 2026-12-07). 1 while that is off.
 */
export const COPIED_END_FRAME_CALLS = 1;

function framesUsd(prices: PriceSheet, kind: FrameKind = {}): number {
  if (!kind.copied) return prices.imageUsd;
  return (prices.replicaImageUsd ?? prices.imageUsd) * (kind.needsEndFrame ? 1 + COPIED_END_FRAME_CALLS : 1);
}

export function estimateRegen(mode: RegenMode, genLength: GenLength, prices: PriceSheet, kind?: FrameKind): number {
  const video = madeSeconds(genLength, prices.videoLengths) * prices.videoUsdPerSec;
  const frame = framesUsd(prices, kind);
  let usd: number;
  switch (mode) {
    case 'video_only':
      usd = video;
      break;
    case 'frame_and_video':
    case 'edit_prompts':
      usd = frame + video;
      break;
    case 'fix_with_ai':
      // Plus the LLM call that rewrites the prompts — an estimate, hence the
      // "up to" on this rung.
      usd = frame + video + prices.promptWriteEstimateUsd;
      break;
  }
  return round(usd * prices.markup);
}

/** Redraw a starter frame only (the frame review), plus its end frame if it has one. */
export function estimateFrameRedraw(needsEndFrame: boolean, prices: PriceSheet, copied = false): number {
  if (copied) return round(framesUsd(prices, { copied, needsEndFrame }) * prices.markup);
  return round(prices.imageUsd * (needsEndFrame ? 2 : 1) * prices.markup);
}

/**
 * What approving a frame review will cost: a video for every shot that has a
 * frame and no clip yet. Pack shots built from the product photo are free.
 */
export function estimateVideos(
  shots: { genLength: number; generated: boolean }[],
  prices: PriceSheet,
): number {
  const secs = shots.filter((s) => s.generated).reduce((n, s) => n + madeSeconds(s.genLength, prices.videoLengths), 0);
  return round(secs * prices.videoUsdPerSec * prices.markup);
}

export function estimateNewClip(
  genLength: GenLength,
  prices: PriceSheet,
  opts?: { writePrompts?: boolean },
): number {
  const writePrompts = opts?.writePrompts ?? true;
  return round(
    (prices.imageUsd +
      madeSeconds(genLength, prices.videoLengths) * prices.videoUsdPerSec +
      (writePrompts ? prices.promptWriteEstimateUsd : 0)) *
      prices.markup,
  );
}

// ── Planning your tiers ─────────────────────────────────────────────────────

/**
 * What a run costs once the user fixes the clips they dislike. Use this — not
 * `estimateRun` — when you size a subscription tier: fixes are charged on top.
 */
export function expectedTrueCost(
  input: RunCostInput,
  prices: PriceSheet,
  rerollRate = 0.1,
): number {
  const quoted = estimateRun(input, prices).total;
  const rerolls = input.genLengths.length * rerollRate;
  const avgGen = (input.genLengths.reduce((a, b) => a + b, 0) /
    Math.max(1, input.genLengths.length)) as GenLength;
  const perReroll = estimateRegen('frame_and_video', avgGen, prices);
  return round(quoted + rerolls * perReroll);
}
