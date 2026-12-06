import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { FFMPEG } from '../render/ffmpeg';
import type { QcIssue } from './clipQcTypes';

const exec = promisify(execFile);

/**
 * The look of a clip, measured — no AI: how bright it is, where its blacks and
 * whites sit, how saturated and how warm it is, against ITS OWN START FRAME.
 * A video model that darkens, washes out or tints the picture it was given
 * makes a shot that no longer matches the frame that was checked against the
 * reference. Idea from github.com/kelano86/reverse-video (per-shot colour grade).
 *
 * Not against the reference: product colours move these numbers as much as a
 * grade does (a black jersey where the reference's was cream). On the dev runs
 * (scripts/check-grade-measure.ts, 2026-12-06) ours against the reference
 * flagged half the kept takes at any useful limit; ours against our own start
 * frame stayed tight (kept takes: warmth −9…+13, saturation 0.62–1.34×).
 * The result is a note — minor, kind other — that never fails a shot or starts a fix.
 */

export interface Grade {
  /** Mean luma, 0–255. */
  luma: number;
  /** Luma at the 2nd and 98th percentile: where the blacks and the whites sit. */
  black: number;
  white: number;
  /** Mean HSV saturation, 0–1. */
  sat: number;
  /** Mean red minus blue over the mid-tones, 0–255 scale: + warm, − cool. */
  warmth: number;
}

export const GRADE_LIMITS = {
  /** Frames a clip is read at. */
  samples: 4,
  /** Clip − start frame mean luma beyond this (grey levels): darker / brighter. */
  luma: 40,
  /** Blacks lifted more than this (a washed-out picture), or whites dropped more than this (a dull one). */
  black: 25,
  white: 30,
  /** Saturation, clip ÷ start frame, outside this. */
  satLo: 0.55,
  satHi: 1.6,
  /** Clip − start frame warmth beyond this. */
  warmth: 20,
} as const;

const W = 64;

/** Grade of raw RGB pixels. Pure. */
export function gradeOfPixels(rgb: Uint8Array | Buffer): Grade {
  const n = Math.floor(rgb.length / 3);
  const hist = new Uint32Array(256);
  let lumaSum = 0, satSum = 0, warmSum = 0, warmN = 0;
  for (let i = 0; i < n; i++) {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    hist[Math.min(255, Math.round(y))]++;
    lumaSum += y;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    satSum += mx ? (mx - mn) / mx : 0;
    // Mid-tones only: clipped whites and crushed blacks carry no colour.
    if (y > 40 && y < 215) {
      warmSum += r - b;
      warmN++;
    }
  }
  const pct = (p: number) => {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= p * n) return v;
    }
    return 255;
  };
  return {
    luma: n ? lumaSum / n : 0,
    black: pct(0.02),
    white: pct(0.98),
    sat: n ? satSum / n : 0,
    warmth: warmN ? warmSum / warmN : 0,
  };
}

const meanGrade = (gs: Grade[]): Grade => {
  const m = (k: keyof Grade) => gs.reduce((s, g) => s + g[k], 0) / gs.length;
  return { luma: m('luma'), black: m('black'), white: m('white'), sat: m('sat'), warmth: m('warmth') };
};

/** The grade of a stretch of a video: frames spread over it, averaged. */
export async function gradeOfStretch(file: string, fromS: number, seconds: number, n: number = GRADE_LIMITS.samples): Promise<Grade | null> {
  const gs: Grade[] = [];
  for (let k = 0; k < n; k++) {
    const at = fromS + (seconds * (k + 0.5)) / n;
    const { stdout } = await exec(
      FFMPEG,
      ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', at.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${W}:-2`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
      { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 },
    ).catch(() => ({ stdout: Buffer.alloc(0) }));
    if (stdout.length >= W * 3 * 8) gs.push(gradeOfPixels(stdout));
  }
  return gs.length ? meanGrade(gs) : null;
}

/** The grade of a picture file. */
export async function gradeOfImage(file: string): Promise<Grade> {
  const data = await sharp(file).resize(W).removeAlpha().raw().toBuffer();
  return gradeOfPixels(data);
}

export interface GradeCompare {
  dLuma: number;
  dBlack: number;
  dWhite: number;
  satRatio: number | null;
  dWarmth: number;
}

export function compareGrades(ours: Grade, ref: Grade): GradeCompare {
  return {
    dLuma: +(ours.luma - ref.luma).toFixed(1),
    dBlack: ours.black - ref.black,
    dWhite: ours.white - ref.white,
    satRatio: ref.sat > 0.04 ? +(ours.sat / ref.sat).toFixed(2) : null,
    dWarmth: +(ours.warmth - ref.warmth).toFixed(1),
  };
}

type Limits = { [K in keyof typeof GRADE_LIMITS]: number };

/** What the comparison says, as notes. */
export function gradeNotes(c: GradeCompare, L: Limits = GRADE_LIMITS): string[] {
  const notes: string[] = [];
  if (c.dLuma <= -L.luma) notes.push(`measured: the picture is darker than its start frame (mean brightness ${Math.round(-c.dLuma)} levels lower)`);
  if (c.dLuma >= L.luma) notes.push(`measured: the picture is brighter than its start frame (mean brightness ${Math.round(c.dLuma)} levels higher)`);
  if (c.dBlack >= L.black) notes.push(`measured: the blacks are lifted (${c.dBlack} levels above its start frame's) — a washed-out look`);
  if (c.dWhite <= -L.white) notes.push(`measured: the whites are dull (${-c.dWhite} levels below its start frame's)`);
  if (c.satRatio != null && c.satRatio < L.satLo) notes.push(`measured: colours are muted — ${c.satRatio}× its start frame's saturation`);
  if (c.satRatio != null && c.satRatio > L.satHi) notes.push(`measured: colours are stronger — ${c.satRatio}× its start frame's saturation`);
  if (c.dWarmth >= L.warmth) notes.push('measured: the picture is warmer (more orange) than its start frame');
  if (c.dWarmth <= -L.warmth) notes.push('measured: the picture is cooler (more blue) than its start frame');
  return notes;
}

/** A clip against the start frame it was made from (the video model's colour drift). */
export async function clipGradeIssues(clipFile: string, startFrameFile: string, seconds: number): Promise<QcIssue[]> {
  const [own, ours] = await Promise.all([gradeOfImage(startFrameFile), gradeOfStretch(clipFile, 0, seconds)]);
  // A flat card (a text shot, a test clip) has no grade to judge.
  if (!ours || own.white - own.black <= 40 || ours.white - ours.black <= 40) return [];
  return gradeNotes(compareGrades(ours, own)).map((note) => ({ kind: 'other', severity: 'minor', note, atS: null }));
}

/** Switch: SOCIAL_GRADE_CHECK=off leaves the grade notes out. */
export const gradeCheckOn = () => (process.env.SOCIAL_GRADE_CHECK ?? '').trim().toLowerCase() !== 'off';
