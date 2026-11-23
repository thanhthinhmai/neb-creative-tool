import { KENBURNS_VERSION, makeMeasuredStillClip } from '../render/kenburns';
import { localPath, save } from '../storage';
import { fitClipToShot } from './replica';
import type { ClipPost } from './templateTypes';

/** Bump when the still's clip changes, so cached ones are rebuilt. */
const STILL_VERSION = 'v1';

/**
 * The clip of a still shot (post.still, lib/social/stillShot.ts): the start
 * frame with the reference's measured zoom and pan, made with ffmpeg here — no
 * video model, nothing to pay — then the shot's other edits (flash, whip, fade)
 * as on any clip. Returns the clip's URL.
 */
export async function stillShotClip(frameUrl: string, seconds: number, aspectRatio: string, post: ClipPost): Promise<string> {
  const still = post.still;
  const frame = localPath(frameUrl);
  if (!still || !frame) throw new Error('This shot has no start frame to make its still from.');
  const mp4 = await makeMeasuredStillClip({ imagePath: frame, seconds, aspectRatio, zoomPerS: still.zoomPerS, panXPerS: still.panXPerS, panYPerS: still.panYPerS });
  const { url } = await save({
    data: mp4,
    ext: 'mp4',
    key: `social-still:${STILL_VERSION}:${KENBURNS_VERSION}|${frameUrl}|${seconds.toFixed(3)}|${aspectRatio}|${still.zoomPerS}|${still.panXPerS}|${still.panYPerS}`,
  });
  // The flash or whip at its cuts, the fade: the still plays at its own length, so no stretch is cut.
  const rest: ClipPost = { ...post };
  delete rest.still;
  delete rest.warp;
  delete rest.fromS;
  delete rest.toS;
  return fitClipToShot(url, seconds, rest);
}
