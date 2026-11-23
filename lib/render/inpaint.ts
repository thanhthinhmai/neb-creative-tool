import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { InferenceSession, Tensor } from 'onnxruntime-node';
import sharp from 'sharp';
import { toolsDir } from '../paths';
import { FFMPEG } from './ffmpeg';

/**
 * Erase rectangles from a video with LaMa (big-lama, ONNX port by Carve,
 * Apache-2.0), frame by frame, on this machine's CPU.
 *
 * Only a crop around each rectangle goes through the model (512×512, its fixed
 * input); the result is blended back into the frame with a soft edge. When the
 * picture around a rectangle has not changed since the last frame the model
 * ran on, that patch is reused: static shots go much faster and the patch does
 * not shimmer from frame to frame.
 *
 * The model (208 MB) is downloaded on first use into toolsDir()/lama, or read
 * from LAMA_MODEL. DirectML fails on this export (a MatMul in the FFT block),
 * so it runs on the CPU: about 2 s per model call on a 6-core desktop.
 */

const MODEL_URL = 'https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx';
const MODEL_BYTES = 208_044_816;
const SIZE = 512;
/** Mean difference (0–255) of the surroundings under which the last patch is reused. */
const REUSE_DIFF = Number(process.env.LAMA_REUSE_DIFF ?? 2.5);
/** The model is let go after this long unused (it holds ~1 GB). */
const IDLE_MS = 10 * 60_000;

/** A rectangle to erase, as fractions (0–1) of the frame: x, y = top-left corner. */
export interface EraseRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function lamaModelPath(): string {
  return process.env.LAMA_MODEL?.trim() || path.join(toolsDir(), 'lama', 'lama_fp32.onnx');
}

let installing: Promise<string> | null = null;

/** The model file, downloaded once when missing. */
export function ensureLamaModel(log: (line: string) => void = console.log): Promise<string> {
  installing ??= (async () => {
    const file = lamaModelPath();
    const have = await stat(file).catch(() => null);
    if (have && (process.env.LAMA_MODEL || have.size === MODEL_BYTES)) return file;
    if (process.env.LAMA_MODEL) throw new Error(`LAMA_MODEL points at ${file}, which does not exist.`);
    await mkdir(path.dirname(file), { recursive: true });
    const part = `${file}.part`;
    log(`[inpaint] downloading the LaMa model (208 MB) to ${file}`);
    await downloadResumable(MODEL_URL, part, MODEL_BYTES, log);
    const got = (await stat(part)).size;
    if (got !== MODEL_BYTES) {
      await rm(part, { force: true });
      throw new Error(`The erase model download was incomplete (${got} of ${MODEL_BYTES} bytes). Try again.`);
    }
    await rename(part, file);
    return file;
  })().finally(() => {
    installing = null;
  });
  return installing;
}

/**
 * The download can stall mid-way with no error (seen at 87 MB of 208): a
 * read that brings nothing for STALL_MS aborts, and the next try asks for the
 * rest with a Range header, so what came already is kept.
 */
const STALL_MS = 45_000;
async function downloadResumable(url: string, part: string, size: number, log: (line: string) => void): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const have = (await stat(part).catch(() => null))?.size ?? 0;
    if (have >= size) return;
    const ctl = new AbortController();
    let timer = setTimeout(() => ctl.abort(), STALL_MS);
    const poke = () => {
      clearTimeout(timer);
      timer = setTimeout(() => ctl.abort(), STALL_MS);
    };
    try {
      const res = await fetch(url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: ctl.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      // A server that ignores Range sends the whole file again: start over.
      const append = have > 0 && res.status === 206;
      const body = Readable.fromWeb(res.body as never);
      body.on('data', poke);
      await pipeline(body, createWriteStream(part, { flags: append ? 'a' : 'w' }));
      return;
    } catch (err) {
      const now = (await stat(part).catch(() => null))?.size ?? 0;
      if (attempt >= 6) throw new Error(`The erase model could not be downloaded (${err instanceof Error ? err.message : err}; ${now} of ${size} bytes). Check the internet connection and try again.`);
      log(`[inpaint] download interrupted at ${Math.round(now / 1e6)} MB (${ctl.signal.aborted ? 'stalled' : err instanceof Error ? err.message : err}), resuming`);
    } finally {
      clearTimeout(timer);
    }
  }
}

let session: Promise<{ ort: typeof import('onnxruntime-node'); s: InferenceSession }> | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
let users = 0;

async function openModel() {
  if (idle) clearTimeout(idle);
  idle = null;
  users++;
  session ??= (async () => {
    const file = await ensureLamaModel();
    const ort = await import('onnxruntime-node');
    const s = await ort.InferenceSession.create(file, { executionProviders: ['cpu'], graphOptimizationLevel: 'all', logSeverityLevel: 3 });
    return { ort, s };
  })().catch((err) => {
    session = null;
    throw err;
  });
  return session;
}

function closeModel() {
  users = Math.max(0, users - 1);
  if (users || !session) return;
  idle = setTimeout(() => {
    const s = session;
    session = null;
    void s?.then((x) => x.s.release()).catch(() => {});
  }, IDLE_MS);
  idle.unref?.();
}

/** One crop around a group of rectangles, in frame pixels, with its masks. */
interface Patch {
  cx: number;
  cy: number;
  cw: number;
  ch: number;
  /** SIZE×SIZE: 1 where the model fills in. */
  mask: Float32Array;
  /** cw×ch: how much of the model's result goes into the frame (soft edge). */
  alpha: Float32Array;
  /** Surroundings (mask 0) of the frame the patch was made from, at SIZE×SIZE, for reuse. */
  keyInput: Buffer | null;
  result: Buffer | null;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Rectangles in pixels, padded, then grouped into crops (rectangles close together share one). */
export function planPatches(rects: EraseRect[], W: number, H: number): Patch[] {
  const pad = Math.max(4, Math.round(Math.max(W, H) * 0.006));
  const boxes = rects
    .map((r) => {
      const x0 = clamp(Math.floor(r.x * W) - pad, 0, W);
      const y0 = clamp(Math.floor(r.y * H) - pad, 0, H);
      const x1 = clamp(Math.ceil((r.x + r.w) * W) + pad, 0, W);
      const y1 = clamp(Math.ceil((r.y + r.h) * H) + pad, 0, H);
      return { x0, y0, x1, y1 };
    })
    .filter((b) => b.x1 - b.x0 >= 2 && b.y1 - b.y0 >= 2);

  // Boxes whose crops would overlap are merged into one.
  const groups: (typeof boxes)[] = [];
  const near = (a: (typeof boxes)[number], b: (typeof boxes)[number]) => {
    const m = Math.max(a.x1 - a.x0, a.y1 - a.y0, b.x1 - b.x0, b.y1 - b.y0);
    return a.x0 - m < b.x1 && b.x0 - m < a.x1 && a.y0 - m < b.y1 && b.y0 - m < a.y1;
  };
  for (const b of boxes) {
    const hit = groups.filter((g) => g.some((o) => near(o, b)));
    const merged = [b, ...hit.flat()];
    for (const g of hit) groups.splice(groups.indexOf(g), 1);
    groups.push(merged);
  }

  return groups.map((g) => {
    const bx0 = Math.min(...g.map((b) => b.x0));
    const by0 = Math.min(...g.map((b) => b.y0));
    const bx1 = Math.max(...g.map((b) => b.x1));
    const by1 = Math.max(...g.map((b) => b.y1));
    // A square-ish crop with as much context as the hole is big (the model needs surroundings to copy).
    const side = Math.max(bx1 - bx0, by1 - by0) * 2 + 64;
    const cw = Math.min(W, Math.max(side, Math.min(256, W)));
    const ch = Math.min(H, Math.max(side, Math.min(256, H)));
    const cx = clamp(Math.round((bx0 + bx1) / 2 - cw / 2), 0, W - cw);
    const cy = clamp(Math.round((by0 + by1) / 2 - ch / 2), 0, H - ch);

    const mask = new Float32Array(SIZE * SIZE);
    for (const b of g) {
      const x0 = Math.floor(((b.x0 - cx) / cw) * SIZE);
      const x1 = Math.ceil(((b.x1 - cx) / cw) * SIZE);
      const y0 = Math.floor(((b.y0 - cy) / ch) * SIZE);
      const y1 = Math.ceil(((b.y1 - cy) / ch) * SIZE);
      for (let y = clamp(y0, 0, SIZE); y < clamp(y1, 0, SIZE); y++) mask.fill(1, y * SIZE + clamp(x0, 0, SIZE), y * SIZE + clamp(x1, 0, SIZE));
    }
    // Full strength inside the inner half of the padding, fading to 0 at the padded edge.
    const alpha = new Float32Array(cw * ch);
    const feather = Math.max(2, pad / 2);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        let best = 0;
        for (const b of g) {
          // Distance in from the padded edge (negative = outside); the drawn rectangle sits `pad` further in.
          const e = Math.min(x + cx - b.x0, b.x1 - 1 - (x + cx), y + cy - b.y0, b.y1 - 1 - (y + cy));
          if (e >= 0) best = Math.max(best, clamp((e + 1) / feather, 0, 1));
        }
        alpha[y * cw + x] = best;
      }
    }
    return { cx, cy, cw, ch, mask, alpha, keyInput: null, result: null };
  });
}

function cropOf(frame: Buffer, W: number, p: Patch): Buffer {
  const out = Buffer.allocUnsafe(p.cw * p.ch * 3);
  for (let y = 0; y < p.ch; y++) frame.copy(out, y * p.cw * 3, ((p.cy + y) * W + p.cx) * 3, ((p.cy + y) * W + p.cx + p.cw) * 3);
  return out;
}

/** Mean difference of the surroundings (outside the mask), sampled. */
function surroundDiff(a: Buffer, b: Buffer, mask: Float32Array): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < SIZE * SIZE; i += 7) {
    if (mask[i]) continue;
    const k = i * 3;
    sum += Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2]);
    n += 3;
  }
  return n ? sum / n : 0;
}

async function fill(m: { ort: typeof import('onnxruntime-node'); s: InferenceSession }, input: Buffer, p: Patch): Promise<Buffer> {
  const N = SIZE * SIZE;
  const img = new Float32Array(3 * N);
  for (let i = 0; i < N; i++) {
    if (p.mask[i]) continue; // the hole goes in black: what was there must not leak into the fill
    img[i] = input[i * 3] / 255;
    img[N + i] = input[i * 3 + 1] / 255;
    img[2 * N + i] = input[i * 3 + 2] / 255;
  }
  const out = await m.s.run({
    image: new m.ort.Tensor('float32', img, [1, 3, SIZE, SIZE]),
    mask: new m.ort.Tensor('float32', p.mask, [1, 1, SIZE, SIZE]),
  });
  const d = (out.output as Tensor).data as Float32Array; // 0–255
  const rgb = Buffer.allocUnsafe(3 * N);
  for (let i = 0; i < N; i++) {
    rgb[i * 3] = clamp(Math.round(d[i]), 0, 255);
    rgb[i * 3 + 1] = clamp(Math.round(d[N + i]), 0, 255);
    rgb[i * 3 + 2] = clamp(Math.round(d[2 * N + i]), 0, 255);
  }
  return sharp(rgb, { raw: { width: SIZE, height: SIZE, channels: 3 } }).resize(p.cw, p.ch, { fit: 'fill', kernel: 'cubic' }).raw().toBuffer();
}

/** One frame (rgb24, W×H) with every patch erased, in place. Returns how many patches ran the model. */
async function eraseFrame(m: Awaited<ReturnType<typeof openModel>>, frame: Buffer, W: number, patches: Patch[]): Promise<number> {
  let ran = 0;
  for (const p of patches) {
    const crop = cropOf(frame, W, p);
    const input = await sharp(crop, { raw: { width: p.cw, height: p.ch, channels: 3 } }).resize(SIZE, SIZE, { fit: 'fill', kernel: 'cubic' }).raw().toBuffer();
    if (!p.result || !p.keyInput || surroundDiff(input, p.keyInput, p.mask) > REUSE_DIFF) {
      p.result = await fill(m, input, p);
      p.keyInput = input;
      ran++;
    }
    const r = p.result;
    for (let y = 0; y < p.ch; y++) {
      for (let x = 0; x < p.cw; x++) {
        const a = p.alpha[y * p.cw + x];
        if (!a) continue;
        const f = ((p.cy + y) * W + p.cx + x) * 3;
        const c = (y * p.cw + x) * 3;
        for (let k = 0; k < 3; k++) frame[f + k] = Math.round(frame[f + k] * (1 - a) + r[c + k] * a);
      }
    }
  }
  return ran;
}

/**
 * A still picture with the rectangles erased (the reference frame a copied shot
 * is drawn from, its on-screen text taken out — lib/social/onScreenText.ts).
 * Returns PNG bytes at the picture's own size.
 */
export async function eraseImage(input: string | Buffer, rects: EraseRect[]): Promise<Buffer> {
  const { data, info } = await sharp(input).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const patches = planPatches(rects, info.width, info.height);
  if (!patches.length) throw new Error('No area to erase.');
  const m = await openModel();
  try {
    const frame = Buffer.from(data);
    await eraseFrame(m, frame, info.width, patches);
    return await sharp(frame, { raw: { width: info.width, height: info.height, channels: 3 } }).png().toBuffer();
  } finally {
    closeModel();
  }
}

export interface EraseVideoArgs {
  /** The source file and the stretch of it (seconds). */
  input: string;
  from: number;
  len: number;
  /** Output size (even numbers) and frame rate. */
  width: number;
  height: number;
  fps: number;
  /** Extra filters before the frames are read, e.g. a speed change (setpts). */
  preFilter?: string | null;
  rects: EraseRect[];
  output: string;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/** The stretch, re-encoded (H.264, no sound) with the rectangles erased from every frame. */
export async function eraseVideo(a: EraseVideoArgs): Promise<{ frames: number; modelRuns: number }> {
  const W = a.width;
  const H = a.height;
  const patches = planPatches(a.rects, W, H);
  if (!patches.length) throw new Error('No area to erase.');
  const m = await openModel();
  const total = Math.max(1, Math.round(a.len * a.fps));
  const vf = [a.preFilter, `scale=${W}:${H}:flags=lanczos`, `fps=${a.fps}`, 'format=rgb24'].filter(Boolean).join(',');
  const dec = spawn(FFMPEG, ['-v', 'error', '-ss', a.from.toFixed(3), '-t', a.len.toFixed(3), '-i', a.input, '-an', '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { windowsHide: true });
  const enc = spawn(
    FFMPEG,
    ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', String(a.fps), '-i', '-', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', a.output],
    { windowsHide: true },
  );
  let decErr = '';
  let encErr = '';
  dec.stderr.on('data', (d) => (decErr += d));
  enc.stderr.on('data', (d) => (encErr += d));
  const encDone = new Promise<number>((res) => enc.on('close', (c) => res(c ?? 1)));
  const decDone = new Promise<number>((res) => dec.on('close', (c) => res(c ?? 1)));
  const kill = () => {
    dec.kill('SIGKILL');
    enc.kill('SIGKILL');
  };
  a.signal?.addEventListener('abort', kill, { once: true });

  const frameBytes = W * H * 3;
  let frames = 0;
  let modelRuns = 0;
  try {
    let pending: Buffer[] = [];
    let have = 0;
    for await (const chunk of dec.stdout as AsyncIterable<Buffer>) {
      pending.push(chunk);
      have += chunk.length;
      while (have >= frameBytes) {
        const all = pending.length === 1 ? pending[0] : Buffer.concat(pending, have);
        const frame = Buffer.from(all.subarray(0, frameBytes));
        const rest = all.subarray(frameBytes);
        pending = rest.length ? [rest] : [];
        have = rest.length;
        if (a.signal?.aborted) throw new Error('Stopped.');
        modelRuns += await eraseFrame(m, frame, W, patches);
        frames++;
        if (!enc.stdin.write(frame)) await new Promise((r) => enc.stdin.once('drain', r));
        a.onProgress?.(Math.min(frames, total), Math.max(total, frames));
      }
    }
    enc.stdin.end();
    const [dc, ec] = await Promise.all([decDone, encDone]);
    if (a.signal?.aborted) throw new Error('Stopped.');
    if (dc !== 0) throw new Error(`Reading the video failed: ${decErr.trim().slice(-400)}`);
    if (ec !== 0) throw new Error(`Writing the erased video failed: ${encErr.trim().slice(-400)}`);
    if (!frames) throw new Error('The stretch had no frames to erase.');
    return { frames, modelRuns };
  } catch (err) {
    kill();
    throw err;
  } finally {
    a.signal?.removeEventListener('abort', kill);
    closeModel();
  }
}
