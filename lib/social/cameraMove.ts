import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FFMPEG } from '../render/ffmpeg';
import { pathOf, type CameraPoint } from './cameraPath';
import { overlayMask, pickPoints, pyramid, stepOf, stillBorder, type Grey, type Step } from './cameraTrack';

const exec = promisify(execFile);

/**
 * How the camera moves in a reference shot, measured — no AI.
 *
 * The analysis (Claude) sees only a shot's first and last frames, and a slow
 * push-in or a small pan changes them so little that it called the camera
 * static (customer feedback 2026-12-01: "small camera moves are easily taken for
 * a static camera"). A static camera then goes into the motion prompt as "the
 * camera does not move", and the clip loses the reference's move.
 *
 * Here points of the set are followed from frame to frame (cameraTrack.ts), text laid
 * over the video left out, and the zoom and shift most of them share is summed over
 * the shot. A camera move goes the same way most of the time and in every quarter of
 * the picture; a hand or a turning product moves one part of it; hand-held drift goes
 * back and forth and sums to little.
 */
export interface CameraMotion {
  /** The main move, or static. */
  kind: 'static' | 'push-in' | 'pull-out' | 'pan-left' | 'pan-right' | 'tilt-up' | 'tilt-down';
  /** Over the whole shot: + = the picture grows (the camera moves closer / zooms in). 0.05 = 5%. */
  zoom: number;
  /** Over the whole shot, as a share of the width / height: + = the picture travels right / down. */
  panX: number;
  panY: number;
  /** Share of the steps that moved the main move's way (0–1). */
  consistency: number;
  /** Most of the move happens in a short part of the shot: a burst, not an even push. */
  uneven?: true;
  /**
   * Out to one side and back again: no net move, but not a still camera either. Kept as a fact only,
   * not told to the plan: asked for "one small arc around the jersey and back", Omni circled it until
   * the jersey was seen edge-on (2026-12-25). A clip that holds still is the better miss.
   */
  sway?: true;
  /** The move over time (cameraPath.ts), for the edit to follow; absent when static or too patchy. */
  path?: CameraPoint[];
  /** One line for the analysis and the motion prompt, e.g. "slow push-in, about 6% closer over the shot". */
  description: string;
}

const W = 240;
const FPS = 10;

export const CAMERA_LIMITS = {
  /** A move at least this big over the shot counts (zoom as a share; pan as a share of the frame). */
  zoom: 0.03,
  pan: 0.035,
  /** …when this share of the steps go its way… */
  consistency: 0.65,
  /** …and on average this share of the followed points move with it. */
  agree: 0.5,
  /** A step fewer points than this agree on says nothing about the camera. */
  stepAgree: 0.35,
  /** A zoom or blur effect at a cut: at most this many steps at either end… */
  edgeSteps: 3,
  /** …each this many times the shot's usual step and at least this big (zoom or shift, share). */
  edgeTimes: 5,
  edge: 0.012,
  /** More of the border's edges than this stayed put: the set did not move, so the camera did not. */
  stillBorder: 0.3,
  /** …asked only of a move this big: a smaller one just blurs the edges. */
  borderFrom: 0.1,
  /** An arc out to one side and back (Astros, the hanging jersey, 2026-12-25): out at least this far, back at least this share of it… */
  swayOut: 0.05,
  swayBack: 0.6,
  /** …this much of each leg going its own way: hand-held drift wanders. */
  swayClean: 0.8,
  /** Share of the frame a second from which a move is called fast, or steady. */
  fast: 0.15,
  steady: 0.04,
} as const;

/** The shot's frames, grey, W wide, FPS a second, lightly blurred against compression noise. */
async function grey(file: string, startS: number, seconds: number): Promise<Grey[]> {
  const { stdout, stderr } = await exec(
    FFMPEG,
    ['-hide_banner', '-nostdin', '-ss', startS.toFixed(3), '-t', seconds.toFixed(3), '-i', file, '-vf', `fps=${FPS},scale=${W}:-2:flags=area,format=gray,gblur=sigma=0.8`, '-an', '-f', 'rawvideo', '-'],
    { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 },
  );
  const m = /, (\d+)x(\d+)/.exec(String(stderr).split('Output #0')[1] ?? '');
  const h = m ? Number(m[2]) : Math.round((W * 16) / 9);
  const n = Math.floor(stdout.length / (W * h));
  return Array.from({ length: n }, (_, i) => ({ w: W, h, px: Float32Array.from(stdout.subarray(i * W * h, (i + 1) * W * h)) }));
}

const pct = (v: number) => `${Math.round(Math.abs(v) * 100)}%`;

interface Move {
  /** Zoom and shift of the step, as shares; null = nothing to go by. */
  z: number;
  x: number;
  y: number;
  /** Roll of the step, radians. */
  r: number;
  agree: number;
  quarters: (number | null)[];
}

/** The steps without a transition's zoom or blur at either end of the shot. */
function withoutEdges(steps: (Move | null)[]): { steps: (Move | null)[]; from: number } {
  const L = CAMERA_LIMITS;
  const size = (m: Move) => Math.max(Math.abs(m.z), Math.abs(m.x), Math.abs(m.y));
  const all = steps.filter((m): m is Move => Boolean(m)).map(size).sort((a, b) => a - b);
  const usual = all[all.length >> 1] ?? 0;
  const jumps = (m: Move | null) => m !== null && size(m) >= L.edge && size(m) >= L.edgeTimes * usual;
  let from = 0;
  let to = steps.length;
  while (from < to && jumps(steps[from])) from++;
  while (to > from && jumps(steps[to - 1])) to--;
  // A longer run is the shot's own fast move, not the cut's.
  if (from > L.edgeSteps) from = 0;
  if (steps.length - to > L.edgeSteps) to = steps.length;
  return { steps: steps.slice(from, to), from };
}

/** The measured camera move of [startS, endS) of `file`, or null when the shot is too short to tell. */
export async function cameraMotionOf(file: string, startS: number, endS: number): Promise<CameraMotion | null> {
  const L = CAMERA_LIMITS;
  // Leave the cuts out: a transition's frames are not the shot.
  const lead = 0.08;
  const seconds = endS - startS - 2 * lead;
  if (seconds < 0.5) return null;
  const px = await grey(file, startS + lead, seconds);
  if (px.length < 3) return null;
  const mask = overlayMask(px);
  const pyramids = px.map(pyramid);
  const raw: (Move | null)[] = [];
  for (let i = 0; i + 1 < px.length; i++) {
    const m: Step | null = stepOf(pyramids[i], pyramids[i + 1], pickPoints(px[i], mask));
    raw.push(m && m.agree >= L.stepAgree ? { z: m.s - 1, x: m.tx / m.w, y: m.ty / m.h, r: Math.atan2(m.r, m.s), agree: m.agree, quarters: m.quarters } : null);
    // The web server and the worker share this thread: let them breathe.
    await new Promise((r) => setImmediate(r));
  }
  const { steps, from } = withoutEdges(raw);
  const seen = steps.filter((m): m is Move => Boolean(m));
  if (seen.length < 2) return { kind: 'static', zoom: 0, panX: 0, panY: 0, consistency: 0, description: 'static camera (measured: no steady camera move)' };
  const zoom = seen.reduce((p, m) => p * (1 + m.z), 1) - 1;
  const panX = seen.reduce((n, m) => n + m.x, 0);
  const panY = seen.reduce((n, m) => n + m.y, 0);
  // The main move: the one furthest past its limit.
  const main = [
    { axis: 'z' as const, v: zoom, r: Math.abs(zoom) / L.zoom },
    { axis: 'x' as const, v: panX, r: Math.abs(panX) / L.pan },
    { axis: 'y' as const, v: panY, r: Math.abs(panY) / L.pan },
  ].sort((a, b) => b.r - a.r)[0];
  const consistency = seen.filter((m) => m[main.axis] * Math.sign(main.v) > 0.0004).length / seen.length;
  const agree = seen.reduce((n, m) => n + m.agree, 0) / seen.length;
  // A camera that closes in makes every part of the picture grow; a hand moving in does not.
  const quarters = [0, 1, 2, 3].map((q) => seen.reduce((n, m) => n + (m.quarters[q] ?? 0), 0) * Math.sign(zoom));
  const everywhere = main.axis !== 'z' || quarters.filter((q) => q > 0).length >= 3;
  const border = Math.abs(main.v) < L.borderFrom ? 0 : stillBorder(px, { zoom, tx: panX * px[0].w, ty: panY * px[0].h });
  const base = { zoom: +zoom.toFixed(3), panX: +panX.toFixed(3), panY: +panY.toFixed(3), consistency: +consistency.toFixed(2) };
  if (main.r < 1 || consistency < L.consistency || agree < L.agree || !everywhere || border > L.stillBorder) {
    const sway = agree >= L.agree ? swayOf(steps, lead + from / FPS) : null;
    return { kind: 'static', ...base, ...(sway ? { sway: true as const } : {}), description: 'static camera (measured: no steady camera move)' };
  }
  const rate = Math.abs(main.v) / seconds;
  const speed = rate >= L.fast ? 'fast' : rate >= L.steady ? 'steady' : 'slow, subtle';
  // The picture grows = the camera closes in; it travels right = the camera pans left; it travels down = the camera tilts up.
  const kind: CameraMotion['kind'] =
    main.axis === 'z' ? (zoom > 0 ? 'push-in' : 'pull-out') : main.axis === 'x' ? (panX > 0 ? 'pan-left' : 'pan-right') : panY > 0 ? 'tilt-up' : 'tilt-down';
  const amount =
    main.axis === 'z'
      ? `about ${pct(zoom)} ${zoom > 0 ? 'closer' : 'further back'} over the shot`
      : `the picture travels about ${pct(main.v)} of the frame ${main.axis === 'x' ? 'across' : 'up or down'} over the shot`;
  const when = burst(steps, main.axis, from, lead);
  const path = pathOf(steps.map((m) => (m ? { s: 1 + m.z, r: m.r, x: m.x, y: m.y } : null)), px[0].h / px[0].w);
  return { kind, ...base, ...(when ? { uneven: true as const } : {}), ...(path ? { path } : {}), description: `${speed} ${kind.replace('-', ' ')} — ${amount}${when} (measured)` };
}

/** An arc out to one side and back, in words; null when the picture does not go out and come back cleanly. */
export function swayOf(steps: ({ x: number } | null)[], startS: number): string | null {
  const L = CAMERA_LIMITS;
  const cum = [0];
  for (const m of steps) cum.push(cum[cum.length - 1] + (m?.x ?? 0));
  const turn = cum.reduce((b, v, i) => (Math.abs(v) > Math.abs(cum[b]) ? i : b), 0);
  const out = cum[turn];
  const side = Math.sign(out);
  if (Math.abs(out) < L.swayOut || turn < 3) return null;
  // The way back ends at its furthest point: a fade or a cut after it reads as anything.
  const rest = cum.slice(turn);
  const end = turn + rest.reduce((b, v, i) => (v * side < rest[b] * side ? i : b), 0);
  const back = Math.abs(out - cum[end]) / Math.abs(out);
  const path = (a: number, b: number) => cum.slice(a + 1, b + 1).reduce((n, v, i) => n + Math.abs(v - cum[a + i]), 0);
  if (back < L.swayBack || Math.abs(out) / path(0, turn) < L.swayClean || Math.abs(out - cum[end]) / path(turn, end) < L.swayClean) return null;
  const at = (i: number) => `${(startS + i / FPS).toFixed(1)}s`;
  const [first, then] = side > 0 ? ['right', 'left'] : ['left', 'right'];
  return `one small, slow arc around the subject and back — the set behind slides about ${pct(out)} of the width to the ${first} until ${at(turn)}, then back to the ${then} by ${at(end)} (measured)`;
}

/** Where most of an uneven move happens: "most of it between 0.4s and 0.9s, then it creeps". Empty for an even one. */
function burst(steps: (Move | null)[], axis: 'z' | 'x' | 'y', from: number, lead: number): string {
  const v = steps.map((m) => Math.abs(m?.[axis] ?? 0));
  const total = v.reduce((a, b) => a + b, 0);
  for (let len = 1; len <= v.length * 0.4; len++) {
    for (let i = 0; i + len <= v.length; i++) {
      if (v.slice(i, i + len).reduce((a, b) => a + b, 0) < total * 0.6) continue;
      const at = (n: number) => `${(lead + (from + n) / FPS).toFixed(1)}s`;
      return `, most of it from ${at(i)} to ${at(i + len)}, the rest slow`;
    }
  }
  return '';
}
