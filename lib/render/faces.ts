import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { InferenceSession } from 'onnxruntime-node';
import sharp from 'sharp';
import { toolsDir } from '../paths';

/**
 * Faces in a picture, found on this machine: OpenCV's YuNet (2023mar, MIT,
 * 0.23 MB) run with onnxruntime-node — no OpenCV, no Python. What
 * reverse-video (github.com/kelano86/reverse-video) measures framing with.
 *
 * The model takes a 640×640 BGR picture (0–255) and answers at three strides
 * (8, 16, 32): per anchor a class and an objectness score, a box (centre offset
 * in cells, log size) and five landmarks. Decoded as OpenCV's
 * FaceDetectorYN does (score = √(cls·obj)), then non-maximum suppression.
 * The picture is fitted into the square from its top-left corner, so the
 * boxes scale straight back.
 */

const MODEL = {
  name: 'face_detection_yunet_2023mar.onnx',
  url: 'https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx',
  sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
} as const;
const SIZE = 640;
const STRIDES = [8, 16, 32] as const;
export const FACE_DETECT = { score: 0.7, nms: 0.3 } as const;
const IDLE_MS = 120_000;

export interface Face {
  /** As fractions of the picture: left, top, right, bottom. */
  box: { x0: number; y0: number; x1: number; y1: number };
  score: number;
  /** The face's height as a share of the picture's shorter side (reverse-video's shot-size measure). */
  size: number;
  /** Centre, as fractions of the picture. */
  cx: number;
  cy: number;
}

const faceDir = () => process.env.FACE_MODELS?.trim() || path.join(toolsDir(), 'faces');

let installing: Promise<void> | null = null;
export function ensureFaceModel(log: (line: string) => void = console.log): Promise<void> {
  installing ??= (async () => {
    await mkdir(faceDir(), { recursive: true });
    const file = path.join(faceDir(), MODEL.name);
    if ((await stat(file).catch(() => null)) && createHash('sha256').update(await readFile(file)).digest('hex') === MODEL.sha256) return;
    log(`[faces] downloading ${MODEL.name}`);
    const res = await fetch(MODEL.url);
    if (!res.ok) throw new Error(`The face model could not be downloaded (HTTP ${res.status}).`);
    const data = Buffer.from(await res.arrayBuffer());
    if (createHash('sha256').update(data).digest('hex') !== MODEL.sha256) throw new Error('The face model came down damaged. Try again.');
    await writeFile(`${file}.part`, data);
    await rename(`${file}.part`, file);
  })().finally(() => {
    installing = null;
  });
  return installing;
}

let session: Promise<{ ort: typeof import('onnxruntime-node'); s: InferenceSession }> | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
function open() {
  session ??= (async () => {
    await ensureFaceModel();
    const ort = await import('onnxruntime-node');
    const s = await ort.InferenceSession.create(path.join(faceDir(), MODEL.name), { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
    return { ort, s };
  })().catch((err) => {
    session = null;
    throw err;
  });
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => {
    const m = session;
    session = null;
    void m?.then((x) => x.s.release()).catch(() => {});
  }, IDLE_MS);
  idle.unref?.();
  return session;
}

const iou = (a: Face['box'], b: Face['box']) => {
  const w = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const h = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = w * h;
  return inter / ((a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter || 1);
};

/** Every face in a picture (a file path or image bytes), largest first. */
export async function detectFaces(input: string | Buffer): Promise<Face[]> {
  const { ort, s } = await open();
  // Frames come from ffmpeg (no EXIF turn to apply).
  const img = sharp(input);
  const meta = await img.metadata();
  const W = meta.width ?? 0;
  const H = meta.height ?? 0;
  if (!W || !H) return [];
  const scale = Math.min(SIZE / W, SIZE / H);
  const w = Math.max(1, Math.round(W * scale));
  const h = Math.max(1, Math.round(H * scale));
  const { data } = await img.resize(w, h).removeAlpha().extend({ right: SIZE - w, bottom: SIZE - h, background: '#000' }).raw().toBuffer({ resolveWithObject: true });
  // NCHW, BGR, 0–255.
  const plane = SIZE * SIZE;
  const x = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    x[i] = data[i * 3 + 2];
    x[plane + i] = data[i * 3 + 1];
    x[2 * plane + i] = data[i * 3];
  }
  const out = await s.run({ input: new ort.Tensor('float32', x, [1, 3, SIZE, SIZE]) });
  const found: Face[] = [];
  for (const st of STRIDES) {
    const cls = out[`cls_${st}`].data as Float32Array;
    const obj = out[`obj_${st}`].data as Float32Array;
    const bbox = out[`bbox_${st}`].data as Float32Array;
    const cols = SIZE / st;
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
      if (score < FACE_DETECT.score) continue;
      const r = Math.floor(i / cols);
      const c = i % cols;
      const cx = (c + bbox[i * 4]) * st;
      const cy = (r + bbox[i * 4 + 1]) * st;
      const bw = Math.exp(bbox[i * 4 + 2]) * st;
      const bh = Math.exp(bbox[i * 4 + 3]) * st;
      // Back to the picture: the square held it from the top-left at `scale`.
      const box = {
        x0: Math.max(0, (cx - bw / 2) / scale / W),
        y0: Math.max(0, (cy - bh / 2) / scale / H),
        x1: Math.min(1, (cx + bw / 2) / scale / W),
        y1: Math.min(1, (cy + bh / 2) / scale / H),
      };
      found.push({ box, score, size: ((box.y1 - box.y0) * H) / Math.min(W, H), cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2 });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const kept: Face[] = [];
  for (const f of found) if (!kept.some((k) => iou(k.box, f.box) > FACE_DETECT.nms)) kept.push(f);
  return kept.sort((a, b) => b.size - a.size);
}
