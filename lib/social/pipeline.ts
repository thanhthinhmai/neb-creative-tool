import { getSetting } from '../settings/general';
/**
 * How Social turns a planned shot into a clip (SOCIAL_PIPELINE).
 *
 *   prompt  (default) Claude writes a complete picture prompt for each shot;
 *           the image model (GPT) draws it with our product photos for that
 *           shot attached, so logos, patches and lettering come from the real
 *           product; Claude's motion prompt then drives the video model (Grok)
 *           from that frame. The scene is never shown, only described: the
 *           prompt carries set, light and hands. (Through a proxy that drops
 *           references, the frame is drawn from the words alone.)
 *   copy    the reference frame itself is redrawn with our product by an edit
 *           model that takes images (fal nano-banana-pro), first and last frame.
 *
 * Both are planned the same way; the plan carries what each needs.
 */
export type SocialPipeline = 'prompt' | 'copy';

export function socialPipeline(): SocialPipeline {
  return getSetting('SOCIAL_PIPELINE') === 'copy' ? 'copy' : 'prompt';
}

/**
 * The clip length to ask for. Grok takes any whole number of seconds from 1
 * to 15, so a 1.87s shot asks for 2 and plays at nearly its own speed; the
 * fixed lengths of the other models (4s at the least) made every short shot
 * play two or three times too fast.
 */
export function freeLengthFor(seconds: number): number | null {
  if (getSetting('VIDEO_PROVIDER') !== 'grok') return null;
  return Math.min(15, Math.max(1, Math.ceil(seconds - 0.02)));
}
