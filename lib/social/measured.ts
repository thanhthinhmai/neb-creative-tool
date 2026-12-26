import type { ReferenceAnalysis } from './schema';
import type { DetectedShot } from './video';

/**
 * What code measured on a reference shot, for the plan (lib/social/analyze.ts planClone). The
 * analysis had the camera line, but the plan read only the analysis's own words about it.
 */
export function measuredFor(s: DetectedShot, a?: ReferenceAnalysis['shots'][number]): string {
  const seconds = s.endS - s.startS;
  const out: string[] = [];
  if (s.still) out.push('a still picture, moved as a whole in the edit: nothing in it moves by itself');
  else if (s.camera && !(a?.cameraStill && s.camera.kind !== 'static')) out.push(s.camera.description.replace(/\s*\(measured[^)]*\)$/, ''));
  if (a?.settledS) out.push(`the product is in place from ${a.settledS.toFixed(1)}s, and only holds after that`);
  if (s.fadeOutS) out.push(`fades to black over its last ${s.fadeOutS.toFixed(1)}s (the edit adds it)`);
  return out.length ? `\nMEASURED over ${seconds.toFixed(2)}s: ${out.join('; ')}.` : '';
}
