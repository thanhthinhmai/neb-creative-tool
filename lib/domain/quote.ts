import { estimateRun, type CreditEstimate } from './pricing';
import { currentPriceSheet, type ModelChoices } from './priceSheet';
import { predictWordTimings } from './prosody';
import { getVoice } from './voices';
import { segmentAudio, type Pace } from './segmenter';
import type { GenLength } from './types';

/**
 * The number shown on the "Review allowances" dialog.
 *
 * Computed on the SERVER, always. A client-computed quote is a client-editable
 * quote, and the whole point of this gate is that no generation starts until a
 * server-authorised amount has been held against the brand's balance.
 */

/**
 * Head-room added to the hold, not to the quoted price.
 *
 * The quote is a prediction (see prosody.ts), so the real run may need a clip
 * or two more than predicted. We hold slightly more than we quote so a run
 * cannot stall halfway through for want of 0.4 credits — and we settle at
 * actuals afterwards, releasing whatever was not used.
 */
export const HOLD_BUFFER = 0.15;

export interface Quote {
  estimate: CreditEstimate;
  /** Whether confirming this charges anything. Off for internal use. */
  billing: boolean;
  /** What we actually reserve against the balance. */
  hold: number;
  predicted: {
    audioSeconds: number;
    segmentCount: number;
    generatedSeconds: number;
    wasteRatio: number;
  };
}

export function quoteRun(input: { script: string; speed: number; voiceId?: string; pace?: Pace; models?: ModelChoices }): Quote {
  // The voice matters: measured rates differ by ~25% between voices, which is
  // a whole clip either way on a 2-minute script.
  const voiceWps = input.voiceId ? getVoice(input.voiceId)?.wps : undefined;
  const words = predictWordTimings(input.script, input.speed, voiceWps);
  const plan = segmentAudio(words, input.pace ?? 'calm');

  // The run's own models: gpt-image frames or a plan account cost what they bill, not the fal defaults
  // (and the planner nothing when it runs on the Claude plan: models.claudePlan).
  const prices = currentPriceSheet(input.models);
  const estimate = estimateRun({
    audioSeconds: plan.audioSeconds,
    // TTS bills the characters sent, not the seconds that come back.
    scriptChars: input.script.length,
    genLengths: plan.segments.map((s) => s.genLength) as GenLength[],
    // The planner decides end frames; before planning we assume the guidance
    // it is given — roughly one segment in ten.
    endFrameCount: Math.round(plan.segments.length * 0.1),
  }, prices);

  return {
    estimate,
    billing: prices.billing,
    hold: Math.round(estimate.total * (1 + HOLD_BUFFER) * 100) / 100,
    predicted: {
      audioSeconds: plan.audioSeconds,
      segmentCount: plan.segments.length,
      generatedSeconds: plan.generatedSeconds,
      wasteRatio: plan.wasteRatio,
    },
  };
}

/**
 * What the run actually consumed, computed after the fact from real counts.
 *
 * Policy decision baked in here: we never settle ABOVE the quoted estimate.
 * The user agreed to a number; absorbing a small prediction miss is cheaper
 * than a support conversation about a bill that grew after they approved it.
 * Overage is logged so the prosody model can be tuned against reality.
 */
export function settleRun(args: {
  quoted: number;
  actual: CreditEstimate;
}): { charge: number; absorbed: number } {
  const charge = Math.min(args.actual.total, args.quoted);
  return {
    charge: Math.round(charge * 100) / 100,
    absorbed: Math.round(Math.max(0, args.actual.total - args.quoted) * 100) / 100,
  };
}
