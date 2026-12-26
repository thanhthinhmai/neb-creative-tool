import { videoProviderFor } from '../providers';
import { usableGenLengths } from '../domain/types';
import { PRODUCT_PACE } from './replica';

/**
 * The clip length to ask a run's video model for.
 *
 * A model that makes any whole number of seconds (Grok with an xAI key: 1–15) is
 * asked for just what the shot needs: a 2 s shot asks for 3 and keeps the first
 * 2.5 s at real pace. The others have fixed lengths (Omni 4/6/8/10, Grok in the
 * browser 6/10/15, Veo 8 on most plans) and are asked for the shortest stored
 * length the shot fits in, which clipSecondsFor rounds up to theirs.
 *
 * The run's own model decides, not the one in Settings: a run that picked Grok
 * while Settings said Flow was planned with Flow's 4 s clips.
 */
export function clipLengthFor(seconds: number, videoChoice?: string | null): number {
  if (makesAnyLength(videoChoice)) return Math.min(15, Math.max(1, Math.ceil(seconds * PRODUCT_PACE - 0.02)));
  const lengths = usableGenLengths();
  return lengths.find((l) => seconds <= l) ?? lengths[lengths.length - 1];
}

export function makesAnyLength(videoChoice?: string | null): boolean {
  const lengths = videoProviderFor(videoChoice).supportedLengths ?? [];
  return [1, 2, 3].every((l) => lengths.includes(l));
}
