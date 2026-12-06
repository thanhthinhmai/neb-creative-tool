import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { InferenceSession } from 'onnxruntime-node';
import { toolsDir } from '../paths';
import { loadCached, save } from '../storage';
import { run as ffmpeg } from './ffmpeg';

/**
 * A sound split in two, on this machine: the voice, and everything else (the
 * music bed, effects, room). Deezer's Spleeter 2-stems (MIT, code and
 * weights), in the ONNX export sherpa-onnx publishes, run with
 * onnxruntime-node on the CPU — no Python, no torch.
 *
 * Why: a UGC clone reads our lines over the reference's MUSIC. Mixing the raw
 * reference track would leave two voices (the creator's, naming their own
 * product, under ours) — so until now a UGC clone had no music unless the user
 * uploaded some. Idea from github.com/kelano86/reverse-video (it splits with
 * Demucs, whose weights have no clear licence; Spleeter's are MIT).
 *
 * How (sherpa-onnx offline-source-separation-spleeter-impl.h):
 *   STFT 4096 / hop 1024, Hann, 44.1 kHz stereo; the magnitudes of the lowest
 *   1024 bins (0–11 kHz) in blocks of 512 frames go through the vocals and the
 *   accompaniment nets; each stem's mask = its estimate² / (sum of both²), put on
 *   the complex spectrum and turned back into sound. Above 11 kHz the nets say
 *   nothing: Spleeter's own "zeros" there would leave the music dull, so the mask
 *   of the top of the known band carries on instead.
 *
 * The two models (≈39 MB) download once into toolsDir()/separate, checked by
 * SHA-256. Sessions are let go after a while unused.
 */

const HF = 'https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems-fp16/resolve/93ba771920ade509f8cbd6825b1a90856c797e08';
const FILES = {
  vocals: { name: 'vocals.fp16.onnx', url: `${HF}/vocals.fp16.onnx`, sha256: '24cef84aedcd1fe87c0b743ef3370ad34dc1fabf6c9014d6128a75a538c7b668' },
  accompaniment: { name: 'accompaniment.fp16.onnx', url: `${HF}/accompaniment.fp16.onnx`, sha256: 'd14cea55793cc531a5875f5f4da08207d1c5ab9292e8e0099a104eecb014fcc0' },
} as const;

/** Bumped when the split changes: a new version is a new cached file, not a stale one. */
const VERSION = 'spleeter2-v1';
const SR = 44100;
const N_FFT = 4096;
const HOP = 1024;
const BINS = N_FFT / 2 + 1;
/** Bins the nets see. */
const NET_BINS = 1024;
/** Frames per block the nets take. */
const BLOCK = 512;
/** Longer sounds are refused: memory grows with the length (≈ 2 MB per second). */
const MAX_SECONDS = 15 * 60;
const IDLE_MS = 120_000;

const sepDir = () => process.env.SEPARATE_MODELS?.trim() || path.join(toolsDir(), 'separate');

async function sha256(file: string): Promise<string> {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

let installing: Promise<void> | null = null;
/** The two models, downloaded once when missing or not what they should be. */
export function ensureSeparateModels(log: (line: string) => void = console.log): Promise<void> {
  installing ??= (async () => {
    await mkdir(sepDir(), { recursive: true });
    for (const f of Object.values(FILES)) {
      const file = path.join(sepDir(), f.name);
      if ((await stat(file).catch(() => null)) && (await sha256(file)) === f.sha256) continue;
      log(`[separate] downloading ${f.name}`);
      const res = await fetch(f.url);
      if (!res.ok) throw new Error(`The voice/music model ${f.name} could not be downloaded (HTTP ${res.status}).`);
      const data = Buffer.from(await res.arrayBuffer());
      if (createHash('sha256').update(data).digest('hex') !== f.sha256) throw new Error(`The voice/music model ${f.name} came down damaged. Try again.`);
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
  vocals: InferenceSession;
  accompaniment: InferenceSession;
}
let models: Promise<Models> | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
function keepAlive() {
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => {
    const m = models;
    models = null;
    void m?.then((x) => Promise.all([x.vocals.release(), x.accompaniment.release()])).catch(() => {});
  }, IDLE_MS);
  idle.unref?.();
}
async function loadModels(): Promise<Models> {
  models ??= (async () => {
    await ensureSeparateModels();
    const ort = await import('onnxruntime-node');
    const opts = { executionProviders: ['cpu'], graphOptimizationLevel: 'all' as const };
    const [vocals, accompaniment] = await Promise.all([
      ort.InferenceSession.create(path.join(sepDir(), FILES.vocals.name), opts),
      ort.InferenceSession.create(path.join(sepDir(), FILES.accompaniment.name), opts),
    ]);
    return { ort, vocals, accompaniment };
  })().catch((err) => {
    models = null;
    throw err;
  });
  keepAlive();
  return models;
}

// ── FFT (radix-2, in place) ──────────────────────────────────────────────────

const LOG2 = Math.log2(N_FFT);
const REV = new Uint32Array(N_FFT);
for (let i = 0; i < N_FFT; i++) {
  let r = 0;
  for (let b = 0; b < LOG2; b++) r |= ((i >> b) & 1) << (LOG2 - 1 - b);
  REV[i] = r;
}
const COS = new Float64Array(N_FFT / 2);
const SIN = new Float64Array(N_FFT / 2);
for (let i = 0; i < N_FFT / 2; i++) {
  COS[i] = Math.cos((2 * Math.PI * i) / N_FFT);
  SIN[i] = Math.sin((2 * Math.PI * i) / N_FFT);
}
/** Periodic Hann, as tf.signal.hann_window (Spleeter's training). */
const WIN = new Float64Array(N_FFT);
for (let i = 0; i < N_FFT; i++) WIN[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT);

/** sign -1: forward; +1: inverse (unscaled). */
function fft(re: Float64Array, im: Float64Array, sign: 1 | -1): void {
  for (let i = 0; i < N_FFT; i++) {
    const j = REV[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= N_FFT; size <<= 1) {
    const half = size >> 1;
    const step = N_FFT / size;
    for (let start = 0; start < N_FFT; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = COS[k * step];
        const wi = sign * SIN[k * step];
        const a = start + k;
        const b = a + half;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
}

// ── the split ────────────────────────────────────────────────────────────────

export interface Stems {
  /** Interleaved stereo at 44.1 kHz. */
  vocals: Float32Array;
  accompaniment: Float32Array;
  sampleRate: number;
}

/** Interleaved stereo float samples at 44.1 kHz from any media file (its first sound stream). */
export async function decodeStereo(file: string): Promise<Float32Array> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sep-'));
  try {
    const raw = path.join(dir, 'a.f32');
    await ffmpeg(['-i', file, '-vn', '-ac', '2', '-ar', String(SR), '-f', 'f32le', '-t', String(MAX_SECONDS), raw]);
    const buf = await readFile(raw);
    return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4)).slice();
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Split interleaved stereo 44.1 kHz samples into voice and the rest. */
export async function separateSamples(pcm: Float32Array, onProgress?: (done: number, total: number) => void): Promise<Stems> {
  const { ort, vocals: vNet, accompaniment: aNet } = await loadModels();
  const n = Math.floor(pcm.length / 2);
  // Pad so every real sample sits under full window cover: N_FFT-HOP before, a block's worth after.
  const lead = N_FFT - HOP;
  const frames = Math.max(1, Math.ceil((n + lead) / HOP));
  const blocks = Math.ceil(frames / BLOCK);
  const totalFrames = blocks * BLOCK;
  const padded = (totalFrames - 1) * HOP + N_FFT;
  const ch = [new Float32Array(padded), new Float32Array(padded)];
  for (let i = 0; i < n; i++) {
    ch[0][lead + i] = pcm[2 * i];
    ch[1][lead + i] = pcm[2 * i + 1];
  }
  const outV = [new Float32Array(padded), new Float32Array(padded)];
  const outA = [new Float32Array(padded), new Float32Array(padded)];
  const wsum = new Float32Array(padded);
  for (let f = 0; f < totalFrames; f++) for (let i = 0; i < N_FFT; i++) wsum[f * HOP + i] += WIN[i] * WIN[i];

  const re = new Float64Array(N_FFT);
  const im = new Float64Array(N_FFT);
  for (let b = 0; b < blocks; b++) {
    // The block's spectra, both channels: kept for the masks, magnitudes for the nets.
    const specRe = [new Float32Array(BLOCK * BINS), new Float32Array(BLOCK * BINS)];
    const specIm = [new Float32Array(BLOCK * BINS), new Float32Array(BLOCK * BINS)];
    const mag = new Float32Array(2 * BLOCK * NET_BINS);
    for (let c = 0; c < 2; c++) {
      for (let f = 0; f < BLOCK; f++) {
        const at = (b * BLOCK + f) * HOP;
        for (let i = 0; i < N_FFT; i++) {
          re[i] = ch[c][at + i] * WIN[i];
          im[i] = 0;
        }
        fft(re, im, -1);
        for (let k = 0; k < BINS; k++) {
          specRe[c][f * BINS + k] = re[k];
          specIm[c][f * BINS + k] = im[k];
        }
        for (let k = 0; k < NET_BINS; k++) mag[c * BLOCK * NET_BINS + f * NET_BINS + k] = Math.hypot(re[k], im[k]);
      }
    }
    const x = new ort.Tensor('float32', mag, [2, 1, BLOCK, NET_BINS]);
    const [vOut, aOut] = await Promise.all([vNet.run({ x }), aNet.run({ x })]);
    const v = vOut.y.data as Float32Array;
    const a = aOut.y.data as Float32Array;
    for (let c = 0; c < 2; c++) {
      for (let f = 0; f < BLOCK; f++) {
        const base = c * BLOCK * NET_BINS + f * NET_BINS;
        // The masks over the known band, and the mean of its top quarter for the bins above it.
        const mV = new Float32Array(BINS);
        let topV = 0;
        for (let k = 0; k < NET_BINS; k++) {
          const vv = v[base + k] * v[base + k];
          const aa = a[base + k] * a[base + k];
          mV[k] = (vv + 5e-11) / (vv + aa + 1e-10);
          if (k >= (NET_BINS * 3) / 4) topV += mV[k];
        }
        topV /= NET_BINS / 4;
        for (let k = NET_BINS; k < BINS; k++) mV[k] = topV;
        const at = (b * BLOCK + f) * HOP;
        for (const [stem, out] of [[0, outV], [1, outA]] as const) {
          for (let k = 0; k < BINS; k++) {
            const m = stem === 0 ? mV[k] : 1 - mV[k];
            re[k] = specRe[c][f * BINS + k] * m;
            im[k] = specIm[c][f * BINS + k] * m;
          }
          // The upper half from the lower (a real signal's spectrum is symmetric).
          for (let k = 1; k < N_FFT / 2; k++) {
            re[N_FFT - k] = re[k];
            im[N_FFT - k] = -im[k];
          }
          fft(re, im, 1);
          const o = out[c];
          for (let i = 0; i < N_FFT; i++) o[at + i] += (re[i] / N_FFT) * WIN[i];
        }
      }
    }
    onProgress?.(b + 1, blocks);
    keepAlive();
  }
  const vocals = new Float32Array(2 * n);
  const accompaniment = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) {
    const w = wsum[lead + i];
    const g = w > 1e-6 ? 1 / w : 0;
    for (let c = 0; c < 2; c++) {
      vocals[2 * i + c] = outV[c][lead + i] * g;
      accompaniment[2 * i + c] = outA[c][lead + i] * g;
    }
  }
  return { vocals, accompaniment, sampleRate: SR };
}

// ── levels ───────────────────────────────────────────────────────────────────

/** Mean power of a stereo window, in dBFS. */
function windowDb(pcm: Float32Array, from: number, to: number): number {
  let s = 0;
  for (let i = from * 2; i < to * 2; i++) s += pcm[i] * pcm[i];
  return 10 * Math.log10(s / Math.max(1, (to - from) * 2) + 1e-12);
}

/** dBFS per 100 ms window. */
export function levelCurve(pcm: Float32Array, sampleRate = SR, windowS = 0.1): number[] {
  const n = Math.floor(pcm.length / 2);
  const w = Math.round(sampleRate * windowS);
  const out: number[] = [];
  for (let at = 0; at + w <= n; at += w) out.push(windowDb(pcm, at, at + w));
  return out;
}

/** Power mean of dB values. */
function powerMean(db: number[]): number {
  if (!db.length) return -120;
  return 10 * Math.log10(db.reduce((s, d) => s + 10 ** (d / 10), 0) / db.length);
}

/** Where a voice speaks: windows within 25 dB of the voice's loud end (its 95th percentile), and above -55 dBFS. */
export function speechWindows(voiceDb: number[]): boolean[] {
  const sorted = [...voiceDb].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? -120;
  return voiceDb.map((d) => d > Math.max(-55, p95 - 25));
}

/** The loudness of a voice while it speaks (dBFS, power mean over its speech windows). */
export function speakingLevel(pcm: Float32Array): number | null {
  const curve = levelCurve(pcm);
  const on = speechWindows(curve);
  const sp = curve.filter((_, i) => on[i]);
  return sp.length >= 5 ? powerMean(sp) : null;
}

export interface BedLevels {
  /** The voice while it speaks (dBFS). Null: no voice found. */
  voiceDb: number | null;
  /** The bed under the voice while it speaks (dBFS). */
  bedUnderVoiceDb: number;
  /** The bed in the pauses (dBFS). Null: no pauses. */
  bedInGapsDb: number | null;
  /** bed under the voice − voice: how far the reference keeps its music under the words (e.g. -14). */
  bedVsVoiceDb: number | null;
  /** Share of the length where the bed plays (above -50 dBFS and within 35 dB of the voice). */
  coverage: number;
  /** Speech share of the length. */
  speechShare: number;
  /** A bed worth keeping: music (or a mix) that plays most of the time at a level one hears. */
  hasBed: boolean;
}

/** What the split says about the reference's mix. */
export function bedLevels(stems: Stems): BedLevels {
  const v = levelCurve(stems.vocals, stems.sampleRate);
  const a = levelCurve(stems.accompaniment, stems.sampleRate);
  const len = Math.min(v.length, a.length);
  const on = speechWindows(v.slice(0, len));
  const vSp = v.filter((_, i) => i < len && on[i]);
  const aSp = a.filter((_, i) => i < len && on[i]);
  const aGap = a.filter((_, i) => i < len && !on[i]);
  const voiceDb = vSp.length >= 5 ? powerMean(vSp) : null;
  const bedUnderVoiceDb = powerMean(aSp.length ? aSp : a.slice(0, len));
  const floor = voiceDb != null ? voiceDb - 35 : -50;
  const coverage = len ? a.slice(0, len).filter((d) => d > Math.max(-50, floor)).length / len : 0;
  const bedVsVoiceDb = voiceDb != null ? bedUnderVoiceDb - voiceDb : null;
  // Room tone and a little bleed sit 30+ dB under a voice; a music bed sits 6–25 dB under it.
  const hasBed = coverage >= 0.5 && (bedVsVoiceDb == null ? bedUnderVoiceDb > -40 : bedVsVoiceDb > -28);
  return {
    voiceDb: voiceDb != null ? +voiceDb.toFixed(1) : null,
    bedUnderVoiceDb: +bedUnderVoiceDb.toFixed(1),
    bedInGapsDb: aGap.length ? +powerMean(aGap).toFixed(1) : null,
    bedVsVoiceDb: bedVsVoiceDb != null ? +bedVsVoiceDb.toFixed(1) : null,
    coverage: +coverage.toFixed(2),
    speechShare: len ? +(on.filter(Boolean).length / len).toFixed(2) : 0,
    hasBed,
  };
}

// ── a reference's bed, cached ────────────────────────────────────────────────

export interface ReferenceBed {
  /** The reference's sound without its voice, as a WAV the app serves. */
  bedUrl: string;
  /** Its voice alone (for checks and listening). */
  voiceUrl: string;
  levels: BedLevels;
}

/** Interleaved stereo float → 16-bit WAV bytes. */
export function wavBytes(pcm: Float32Array, sampleRate = SR): Buffer {
  const frames = Math.floor(pcm.length / 2);
  const buf = Buffer.alloc(44 + frames * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + frames * 4, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames * 2; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(pcm[i] * 32767))), 44 + i * 2);
  return buf;
}

const inFlight = new Map<string, Promise<ReferenceBed>>();

/**
 * The reference's music bed (its sound without the voice) and how its mix sits,
 * split once per reference file and kept (storage key: the file's bytes + VERSION).
 */
export async function referenceBed(file: string, log: (line: string) => void = console.log): Promise<ReferenceBed> {
  const digest = createHash('sha256').update(await readFile(file)).digest('hex');
  const key = `reference-bed|${VERSION}|${digest}`;
  const cached = await loadCached<{ voiceUrl: string; levels: BedLevels }>(key, 'wav');
  if (cached) return { bedUrl: cached.url, voiceUrl: cached.meta.voiceUrl, levels: cached.meta.levels };
  let job = inFlight.get(key);
  if (!job) {
    job = (async () => {
      const t0 = Date.now();
      const pcm = await decodeStereo(file);
      const stems = await separateSamples(pcm);
      const levels = bedLevels(stems);
      const voice = await save({ data: wavBytes(stems.vocals), ext: 'wav', key: `reference-voice|${VERSION}|${digest}` });
      const bed = await save({ data: wavBytes(stems.accompaniment), ext: 'wav', key, meta: { voiceUrl: voice.url, levels } });
      log(`[separate] ${path.basename(file)}: ${(pcm.length / 2 / SR).toFixed(1)} s split in ${((Date.now() - t0) / 1000).toFixed(1)} s · ${JSON.stringify(levels)}`);
      return { bedUrl: bed.url, voiceUrl: voice.url, levels };
    })().finally(() => inFlight.delete(key));
    inFlight.set(key, job);
  }
  return job;
}
