import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { InferenceSession } from 'onnxruntime-node';
import sharp from 'sharp';
import { toolsDir } from '../paths';

/**
 * Text in a picture, read on this machine: PaddleOCR PP-OCRv5 (Apache-2.0) as
 * the ONNX exports RapidOCR publishes, run with onnxruntime-node on the CPU —
 * no Python. The same models rea-video reads captions with
 * (github.com/JuneYaooo/rea-video, rea_video/overlay.py).
 *
 *   detect     DBNet: a probability map of "text here", thresholded into
 *              line boxes (axis-aligned: captions and titles are level).
 *   recognise  each line, 48 px high, through the Latin recogniser (accents
 *              kept: "Día de los Muertos"), decoded by CTC.
 *
 * The models (≈13 MB) are downloaded once into toolsDir()/ocr, checked by
 * SHA-256. Sessions are let go after a while unused.
 */

const BASE = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0';
const FILES = {
  det: { name: 'ch_PP-OCRv5_det_mobile.onnx', url: `${BASE}/onnx/PP-OCRv5/det/ch_PP-OCRv5_det_mobile.onnx`, sha256: '4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae' },
  rec: { name: 'latin_PP-OCRv5_rec_mobile.onnx', url: `${BASE}/onnx/PP-OCRv5/rec/latin_PP-OCRv5_rec_mobile.onnx`, sha256: 'b20bd37c168a570f583afbc8cd7925603890efbcdc000a59e22c269d160b5f5a' },
  dict: { name: 'ppocrv5_latin_dict.txt', url: `${BASE}/paddle/PP-OCRv5/rec/latin_PP-OCRv5_rec_mobile/ppocrv5_latin_dict.txt`, sha256: '3c0a8a79b612653c25f765271714f71281e4e955962c153e272b7b8c1d2b13ff' },
} as const;

/** The longest side the detector sees (PaddleOCR's own default for mobile models). */
const DET_SIDE = 960;
const DET = { thresh: 0.3, boxThresh: 0.5, unclip: 1.6, minSide: 3 } as const;
const REC_H = 48;
/** Lines read below this confidence are dropped. */
const MIN_SCORE = 0.5;
const IDLE_MS = 120_000;

export interface TextLine {
  text: string;
  score: number;
  /** As fractions of the picture (0–1): left, top, right, bottom. */
  box: { x0: number; y0: number; x1: number; y1: number };
}

const ocrDir = () => process.env.OCR_MODELS?.trim() || path.join(toolsDir(), 'ocr');

async function sha256(file: string): Promise<string> {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

let installing: Promise<void> | null = null;

/** The three files, downloaded once when missing or not what they should be. */
export function ensureOcrModels(log: (line: string) => void = console.log): Promise<void> {
  installing ??= (async () => {
    await mkdir(ocrDir(), { recursive: true });
    for (const f of Object.values(FILES)) {
      const file = path.join(ocrDir(), f.name);
      if ((await stat(file).catch(() => null)) && (await sha256(file)) === f.sha256) continue;
      log(`[ocr] downloading ${f.name}`);
      const res = await fetch(f.url);
      if (!res.ok) throw new Error(`The text-reading model ${f.name} could not be downloaded (HTTP ${res.status}).`);
      const data = Buffer.from(await res.arrayBuffer());
      if (createHash('sha256').update(data).digest('hex') !== f.sha256) throw new Error(`The text-reading model ${f.name} came down damaged. Try again.`);
      const part = `${file}.part`;
      await writeFile(part, data);
      await rename(part, file);
    }
  })().finally(() => {
    installing = null;
  });
  return installing;
}

interface Models {
  ort: typeof import('onnxruntime-node');
  det: InferenceSession;
  rec: InferenceSession;
  chars: string[];
}
let models: Promise<Models> | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;

async function open(): Promise<Models> {
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => {
    const m = models;
    models = null;
    void m?.then((x) => Promise.all([x.det.release(), x.rec.release()])).catch(() => {});
  }, IDLE_MS);
  idle.unref?.();
  models ??= (async () => {
    await ensureOcrModels();
    const ort = await import('onnxruntime-node');
    const opts = { executionProviders: ['cpu'], graphOptimizationLevel: 'all', logSeverityLevel: 3 } as const;
    const [det, rec, dict] = await Promise.all([
      ort.InferenceSession.create(path.join(ocrDir(), FILES.det.name), opts),
      ort.InferenceSession.create(path.join(ocrDir(), FILES.rec.name), opts),
      readFile(path.join(ocrDir(), FILES.dict.name), 'utf8'),
    ]);
    // CTC: index 0 is "blank", then the dictionary, then a space.
    const chars = ['', ...dict.split(/\r?\n/).filter((l, i, all) => l.length || i < all.length - 1), ' '];
    return { ort, det, rec, chars };
  })().catch((err) => {
    models = null;
    throw err;
  });
  return models;
}

/** An RGB picture as raw bytes. */
interface Rgb {
  data: Buffer;
  w: number;
  h: number;
}

async function loadRgb(input: string | Buffer): Promise<Rgb> {
  const { data, info } = await sharp(input).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

/** A region of the picture resized to dw×dh, as CHW floats in BGR order, (v/255 − mean)/std per channel. */
function tensorOf(img: Rgb, x0: number, y0: number, sw: number, sh: number, dw: number, dh: number, mean: number[], std: number[]): Float32Array {
  const out = new Float32Array(3 * dw * dh);
  const plane = dw * dh;
  for (let y = 0; y < dh; y++) {
    const fy = y0 + ((y + 0.5) * sh) / dh - 0.5;
    const yi = Math.max(0, Math.min(img.h - 1, Math.floor(fy)));
    const yj = Math.min(img.h - 1, yi + 1);
    const ty = Math.min(1, Math.max(0, fy - yi));
    for (let x = 0; x < dw; x++) {
      const fx = x0 + ((x + 0.5) * sw) / dw - 0.5;
      const xi = Math.max(0, Math.min(img.w - 1, Math.floor(fx)));
      const xj = Math.min(img.w - 1, xi + 1);
      const tx = Math.min(1, Math.max(0, fx - xi));
      for (let c = 0; c < 3; c++) {
        const p = (yy: number, xx: number) => img.data[(yy * img.w + xx) * 3 + c];
        const v = (p(yi, xi) * (1 - tx) + p(yi, xj) * tx) * (1 - ty) + (p(yj, xi) * (1 - tx) + p(yj, xj) * tx) * ty;
        // PaddleOCR reads pictures as BGR: channel 0 of the tensor is blue.
        const k = 2 - c;
        out[k * plane + y * dw + x] = (v / 255 - mean[k]) / std[k];
      }
    }
  }
  return out;
}

/** Line boxes in picture pixels, with their mean "text" probability. */
async function detect(m: Models, img: Rgb): Promise<{ x0: number; y0: number; x1: number; y1: number; score: number }[]> {
  const ratio = Math.min(1, DET_SIDE / Math.max(img.w, img.h));
  const dw = Math.max(32, Math.round((img.w * ratio) / 32) * 32);
  const dh = Math.max(32, Math.round((img.h * ratio) / 32) * 32);
  const input = tensorOf(img, 0, 0, img.w, img.h, dw, dh, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
  const res = await m.det.run({ [m.det.inputNames[0]]: new m.ort.Tensor('float32', input, [1, 3, dh, dw]) });
  const prob = res[m.det.outputNames[0]].data as Float32Array;
  const seen = new Uint8Array(dw * dh);
  const boxes: { x0: number; y0: number; x1: number; y1: number; score: number }[] = [];
  const stack: number[] = [];
  for (let start = 0; start < dw * dh; start++) {
    if (seen[start] || prob[start] <= DET.thresh) continue;
    // One connected region of "text" (8-neighbours).
    let x0 = dw, y0 = dh, x1 = -1, y1 = -1, sum = 0, n = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % dw;
      const y = (i - x) / dw;
      sum += prob[i];
      n++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= dw || ny >= dh) continue;
          const j = ny * dw + nx;
          if (!seen[j] && prob[j] > DET.thresh) {
            seen[j] = 1;
            stack.push(j);
          }
        }
      }
    }
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    const score = sum / n;
    if (Math.min(bw, bh) < DET.minSide || score < DET.boxThresh) continue;
    // DBNet's map is shrunk inside each line: grown back by area × ratio / perimeter.
    const d = (bw * bh * DET.unclip) / (2 * (bw + bh));
    const sx = img.w / dw;
    const sy = img.h / dh;
    boxes.push({
      x0: Math.max(0, (x0 - d) * sx),
      y0: Math.max(0, (y0 - d) * sy),
      x1: Math.min(img.w, (x1 + 1 + d) * sx),
      y1: Math.min(img.h, (y1 + 1 + d) * sy),
      score,
    });
  }
  return boxes;
}

/** One line's text, by greedy CTC decoding. */
async function recognise(m: Models, img: Rgb, b: { x0: number; y0: number; x1: number; y1: number }): Promise<{ text: string; score: number }> {
  const sw = b.x1 - b.x0;
  const sh = b.y1 - b.y0;
  const dw = Math.max(16, Math.min(1600, Math.round((REC_H * sw) / sh)));
  const input = tensorOf(img, b.x0, b.y0, sw, sh, dw, REC_H, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
  const res = await m.rec.run({ [m.rec.inputNames[0]]: new m.ort.Tensor('float32', input, [1, 3, REC_H, dw]) });
  const out = res[m.rec.outputNames[0]];
  const [, steps, classes] = out.dims as number[];
  const p = out.data as Float32Array;
  let text = '';
  let last = 0;
  let conf = 0;
  let kept = 0;
  for (let t = 0; t < steps; t++) {
    let best = 0;
    let bv = -Infinity;
    for (let c = 0; c < classes; c++) {
      const v = p[t * classes + c];
      if (v > bv) {
        bv = v;
        best = c;
      }
    }
    if (best !== 0 && best !== last) {
      text += m.chars[best] ?? '';
      conf += bv;
      kept++;
    }
    last = best;
  }
  return { text: text.trim(), score: kept ? conf / kept : 0 };
}

/** Every line of text in a picture (a file path or image bytes), top to bottom. */
export async function readText(input: string | Buffer): Promise<TextLine[]> {
  const m = await open();
  const img = await loadRgb(input);
  const out: TextLine[] = [];
  for (const b of await detect(m, img)) {
    const r = await recognise(m, img, b);
    if (!r.text || r.score < MIN_SCORE) continue;
    out.push({ text: r.text, score: Math.round(r.score * 1000) / 1000, box: { x0: b.x0 / img.w, y0: b.y0 / img.h, x1: b.x1 / img.w, y1: b.y1 / img.h } });
  }
  return out.sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0);
}

/** Drop the downloaded models (tests). */
export async function removeOcrModels(): Promise<void> {
  await rm(ocrDir(), { recursive: true, force: true });
}
