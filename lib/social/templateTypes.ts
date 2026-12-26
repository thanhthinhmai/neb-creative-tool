import type { CameraPoint } from './cameraPath';
import type { OverlayStyle } from '../domain/captions';
import type { StillMove } from './stillShot';

/**
 * The edit applied to a shot's vendor clip before it fills the shot, kept in a
 * template so a new product's clip gets the treatment the accepted one did.
 *
 *   fromS / toS    the stretch of the clip used, in the clip's own seconds
 *                  (a Veo clip is 8s): the hand gliding in, before it wanders off
 *   pushIn         a camera push added over the shot, as a fraction (0.13 = 13%),
 *                  easing in — when the model left the camera still
 *   interpolate    motion-interpolate when the stretch is slowed down, so a slow
 *                  glide does not stutter
 *   fadeOutS       fade to black over the shot's last seconds
 */
export interface ClipPost {
  fromS?: number;
  toS?: number;
  pushIn?: number;
  /** The reference's own path of that push (lib/social/cameraPath.ts): its timing and where it aims. Without it: an even ease to the middle. */
  pushPath?: CameraPoint[];
  interpolate?: boolean;
  fadeOutS?: number;
  /** A white flash at the cut: the clip opens bright and settles over this many seconds (the reference's flash transition). */
  flashInS?: number;
  /** The clip brightens over its last seconds into the next shot's flash. */
  flashOutS?: number;
  /** A zoom/spin transition in: the clip opens larger, turned and smeared, settling over this many seconds. */
  whipInS?: number;
  /** The clip pushes in and smears over its last seconds, into the next shot's whip. */
  whipOutS?: number;
  /** The motion prompt asks for the whole action inside fromS–toS (a very short shot), instead of over the whole clip. */
  actionInWindow?: boolean;
  /**
   * How the reference's measured camera move is made, decided at planning (lib/social/replica.ts shotWindow):
   *   edit-zoom   a push-in on a still product: the clip is asked for a locked camera, pushIn adds the measured amount
   *   whole-clip  a fast push: the whole clip is played inside the shot, no real-pace window
   */
  cameraPlan?: 'edit-zoom' | 'whole-clip';
  /** The reference's hand-held camera path is put on the clip (lib/social/cameraShake.ts): a selfie or phone-in-hand shot. */
  handheld?: boolean;
  /**
   * A re-timed stretch (lib/social/autoWindow.ts warp): knots [shot second, clip second],
   * both rising, from fromS to toS. Between knots the clip plays at an even speed, so its
   * moves land where the reference's do; a knot that repeats a clip second holds that frame.
   * Belongs to one vendor clip: a new take or a hand edit drops it.
   */
  warp?: [number, number][];
  /**
   * The reference shot is a still picture (lib/social/stillShot.ts): the clip is
   * our start frame with the reference's measured zoom and pan, made here —
   * no video model. A regeneration the user starts drops it (a real clip then).
   */
  still?: StillMove;
}

/** The post without its re-timing (a template, a new take: the warp belongs to one vendor clip). */
export function withoutWarp(post: ClipPost): ClipPost {
  const rest = { ...post };
  delete rest.warp;
  return rest;
}

/** One shot of a Social template. */
export interface TemplateShot {
  /** Position in the finished video. */
  index: number;
  startS: number;
  endS: number;
  /** The clip length asked of the video model (it may make longer, e.g. Veo's 8s). */
  genLength: number;
  /** The moment of the reference video the start frame copies (composition, set, hands, size of the product). */
  sceneAt: number;
  /** The moment the end frame copies, for a shot that must land somewhere (a jersey turned to its back). */
  sceneEndAt: number | null;
  /** False: the end frame was only drawn for checking, the clip was made from the start frame. Missing (older templates) = sent. */
  endFrameToVideo?: boolean;
  /**
   * A picture to recreate in place of the reference's frame at sceneAt /
   * sceneEndAt: the clone changed this shot (the reference's hanging jersey
   * made Veo spin it every take; the accepted shot is a hand turning the
   * hanger front to back), so new products copy the example's frames instead.
   */
  sceneUrl?: string | null;
  sceneEndUrl?: string | null;
  /**
   * What of the product this frame shows, briefly ("the FRONT: …, the patch at the LEFT side of the image"),
   * written for the example product and adapted for a new one. The frame
   * instruction is built around it (templateFrameInstruction).
   */
  view: string;
  /**
   * The reference frame's composition in words (how much of the product is
   * in frame, where it starts and ends, where the hands are): the image model
   * held the framing only when told it explicitly.
   */
  framing?: string | null;
  endFraming?: string | null;
  /** The end frame's view (the product turned to its back); null = no end frame or the same view. */
  endView: string | null;
  /** What moves, written for the example product, adapted for a new one. */
  motion: string;
  cameraFixed: boolean;
  hasPerson: boolean;
  overlayText: string | null;
  overlayStyle: OverlayStyle | null;
  post: ClipPost | null;
  /**
   * What this shot must look like and the mistakes it invites, learned from
   * earlier clones — handed to the frame and clip checks.
   */
  qcNotes?: string | null;
}
