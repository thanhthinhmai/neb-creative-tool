import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FFMPEG } from '../render/ffmpeg';
import { bestMove } from './stillShot';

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
 * Here the whole picture's zoom and shift is fitted between frames 0.2 s apart
 * (stillShot.ts bestMove) and summed over the shot. A camera move is the same way
 * most of the time and explains most of the change; a hand or a turning product
 * moves one part of the picture and is not fitted by a whole-picture move;
 * hand-held drift goes back and forth and sums to little.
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
  /** One line for the analysis and the motion prompt, e.g. "slow push-in, about 6% closer over the shot". */
  description: string;
}

const W = 96;
const FPS = 10;
/** Frames this far apart are compared (a slow move shows over the compression noise). */
const STEP_S = 0.2;
/**
 * The fitted zoom comes out about 0.75 of the real one (bestMove settles short of it): synthetic
 * push-ins of 2%, 4% and a 6% pull-out measured 1.3%, 2.9% and 4.4% over the shot
 * (scripts/zz-test-feedback7.ts, 2026-12-01), the same at 0.2, 0.4 and 0.6 s steps; pans measure true.
 */
const ZOOM_GAIN = 1.3;

export const CAMERA_LIMITS = {
  /** A move at least this big over the shot counts (zoom as a share; pan as a share of the frame). */
  zoom: 0.03,
  pan: 0.035,
  /** …when this share of the steps go its way… */
  consistency: 0.65,
  /** …and in this share of the steps the whole-picture move explains the change (residual ≤ explained × before). */
  explainedShare: 0.5,
  explained: 0.85,
  /** A step that changed less than this (grey levels) carries no move. */
  quiet: 0.5,
} as const;

/** The shot's frames, grey, W wide, FPS a second, lightly blurred against compression noise. */
async function grey(file: string, startS: number, seconds: number): Promise<{ px: Uint8Array[]; w: number; h: number }> {
  const { stdout, stderr } = await exec(
    FFMPEG,
    ['-hide_banner', '-nostdin', '-ss', startS.toFixed(3), '-t', seconds.toFixed(3), '-i', file, '-vf', `fps=${FPS},scale=${W}:-2,format=gray,gblur=sigma=1`, '-an', '-f', 'rawvideo', '-'],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
  );
  const m = /, (\d+)x(\d+)/.exec(String(stderr).split('Output #0')[1] ?? '');
  const h = m ? Number(m[2]) : Math.round((W * 16) / 9);
  const n = Math.floor(stdout.length / (W * h));
  const px: Uint8Array[] = [];
  for (let i = 0; i < n; i++) px.push(new Uint8Array(stdout.subarray(i * W * h, (i + 1) * W * h)));
  return { px, w: W, h };
}

const pct = (v: number) => `${Math.round(Math.abs(v) * 100)}%`;

/** The measured camera move of [startS, endS) of `file`, or null when the shot is too short to tell. */
export async function cameraMotionOf(file: string, startS: number, endS: number): Promise<CameraMotion | null> {
  const L = CAMERA_LIMITS;
  // Leave the cuts out: a transition's frames are not the shot.
  const from = startS + 0.08;
  const seconds = endS - startS - 0.16;
  if (seconds < 0.5) return null;
  const { px, w, h } = await grey(file, from, seconds);
  const k = Math.max(1, Math.round(STEP_S * FPS));
  const steps: { s: number; tx: number; ty: number; explained: boolean; quiet: boolean }[] = [];
  for (let i = 0; i + k < px.length; i += k) {
    const m = bestMove(px[i], px[i + k], w, h);
    const quiet = m.before < L.quiet;
    steps.push({ s: m.s, tx: m.tx, ty: m.ty, quiet, explained: quiet || m.residual <= L.explained * m.before });
  }
  if (steps.length < 2) return null;
  const moving = steps.filter((x) => !x.quiet);
  const zoom = (steps.reduce((p, x) => p * (x.quiet ? 1 : x.s), 1) - 1) * ZOOM_GAIN;
  const panX = steps.reduce((n, x) => n + (x.quiet ? 0 : x.tx), 0) / w;
  const panY = steps.reduce((n, x) => n + (x.quiet ? 0 : x.ty), 0) / h;
  // The main move: the one furthest past its limit.
  const scores = [
    { axis: 'zoom' as const, v: zoom, r: Math.abs(zoom) / L.zoom },
    { axis: 'x' as const, v: panX, r: Math.abs(panX) / L.pan },
    { axis: 'y' as const, v: panY, r: Math.abs(panY) / L.pan },
  ].sort((a, b) => b.r - a.r);
  const main = scores[0];
  const part = (x: (typeof steps)[number]) => (main.axis === 'zoom' ? x.s - 1 : main.axis === 'x' ? x.tx : x.ty);
  const along = moving.filter((x) => Math.sign(part(x)) === Math.sign(main.v) && Math.abs(part(x)) > 1e-6).length;
  const consistency = moving.length ? along / moving.length : 0;
  const explainedShare = moving.length ? moving.filter((x) => x.explained).length / moving.length : 1;
  const base = { zoom: +zoom.toFixed(3), panX: +panX.toFixed(3), panY: +panY.toFixed(3), consistency: +consistency.toFixed(2) };
  if (main.r < 1 || consistency < L.consistency || explainedShare < L.explainedShare) {
    return { kind: 'static', ...base, description: 'static camera (measured: no steady camera move)' };
  }
  const speed = main.r >= 4 ? 'fast' : main.r >= 2 ? 'steady' : 'slow, subtle';
  // The picture grows = the camera closes in; it travels right = the camera pans left; it travels down = the camera tilts up.
  const kind: CameraMotion['kind'] =
    main.axis === 'zoom' ? (zoom > 0 ? 'push-in' : 'pull-out') : main.axis === 'x' ? (panX > 0 ? 'pan-left' : 'pan-right') : panY > 0 ? 'tilt-up' : 'tilt-down';
  const amount =
    main.axis === 'zoom'
      ? `about ${pct(zoom)} ${zoom > 0 ? 'closer' : 'further back'} over the shot`
      : `the picture travels about ${pct(main.v)} of the frame ${main.axis === 'x' ? 'across' : 'up or down'} over the shot`;
  return { kind, ...base, description: `${speed} ${kind.replace('-', ' ')} — ${amount} (measured)` };
}
