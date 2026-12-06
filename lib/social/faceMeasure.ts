import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { detectFaces, type Face } from '../render/faces';
import { run as ffmpeg } from '../render/ffmpeg';
import { localPath } from '../storage';
import type { FrameQcIssue, QcIssue } from './clipQcTypes';

/**
 * Framing of a person, measured — no AI: the largest face's size (its height
 * as a share of the frame's shorter side) and its centre, ours against the
 * reference's. A face half the reference's size is a wider shot than the
 * reference; one off to the side is framed elsewhere. Idea from
 * github.com/kelano86/reverse-video (YuNet face size → shot size).
 *
 * Reported as notes (minor, kind other): they do not fail a shot or start a
 * fix until the limits are calibrated on accepted takes
 * (scripts/check-face-measure.ts prints the numbers).
 */

export const FACE_LIMITS = {
  /** Frames a clip is sampled at. */
  samples: 3,
  /** Faces smaller than this (share of the shorter side) are background people, not the shot's subject. */
  minSize: 0.04,
  /** The reference shows a face in at least this share of the samples for the shot to be judged. */
  minShare: 0.6,
  /** Ours ÷ reference face size outside this: another shot size. */
  sizeLo: 0.6,
  sizeHi: 1.6,
  /** A drawn frame is held tighter: kept frames ran 0.83–1.16 (check-face-measure, 66 shots, 2026-12-06), kept clips 0.64–1.41. */
  frameLo: 0.7,
  frameHi: 1.4,
  /** Centre moved more than this (share of the width / height). */
  shiftX: 0.18,
  shiftY: 0.15,
} as const;

export interface FaceCompare {
  /** Median face size, ours ÷ reference; null when one side has no face. */
  sizeRatio: number | null;
  /** Centre of ours minus the reference's, fractions of the frame. */
  dx: number | null;
  dy: number | null;
  refShare: number;
  ourShare: number;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** The shot's subject: the largest face, if it is big enough to be one. */
const subject = (faces: Face[]) => faces.find((f) => f.size >= FACE_LIMITS.minSize) ?? null;

/** The subject face in frames spread over a stretch of a video. */
export async function faceSamples(file: string, fromS: number, seconds: number, n: number = FACE_LIMITS.samples): Promise<(Face | null)[]> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'faces-'));
  try {
    const out: (Face | null)[] = [];
    for (let k = 0; k < n; k++) {
      const at = fromS + (seconds * (k + 0.5)) / n;
      const png = path.join(dir, `${k}.jpg`);
      await ffmpeg(['-ss', at.toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '3', png]).catch(() => null);
      const data = await readFile(png).catch(() => null);
      out.push(data ? subject(await detectFaces(data)) : null);
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export function compareFaces(ours: (Face | null)[], ref: (Face | null)[]): FaceCompare {
  const o = ours.filter((f): f is Face => Boolean(f));
  const r = ref.filter((f): f is Face => Boolean(f));
  const both = o.length && r.length;
  return {
    sizeRatio: both ? +(median(o.map((f) => f.size)) / median(r.map((f) => f.size))).toFixed(2) : null,
    dx: both ? +(median(o.map((f) => f.cx)) - median(r.map((f) => f.cx))).toFixed(3) : null,
    dy: both ? +(median(o.map((f) => f.cy)) - median(r.map((f) => f.cy))).toFixed(3) : null,
    refShare: ref.length ? r.length / ref.length : 0,
    ourShare: ours.length ? o.length / ours.length : 0,
  };
}

/** What the comparison says, as notes. Empty when the reference shows no face to judge by. */
export function faceNotes(c: FaceCompare, L: { minShare: number; sizeLo: number; sizeHi: number; shiftX: number; shiftY: number } = FACE_LIMITS): string[] {
  if (c.refShare < L.minShare) return [];
  if (c.ourShare === 0) return ['measured: the reference shows a face here, ours shows none (turned away, cropped out or too small)'];
  const notes: string[] = [];
  if (c.sizeRatio != null && c.sizeRatio < L.sizeLo) notes.push(`measured: the face is ${c.sizeRatio}× the reference's size — a wider shot than the reference`);
  if (c.sizeRatio != null && c.sizeRatio > L.sizeHi) notes.push(`measured: the face is ${c.sizeRatio}× the reference's size — a closer shot than the reference`);
  if (c.dx != null && Math.abs(c.dx) > L.shiftX) notes.push(`measured: the face sits ${Math.round(Math.abs(c.dx) * 100)}% of the width further ${c.dx > 0 ? 'right' : 'left'} than in the reference`);
  if (c.dy != null && Math.abs(c.dy) > L.shiftY) notes.push(`measured: the face sits ${Math.round(Math.abs(c.dy) * 100)}% of the height ${c.dy > 0 ? 'lower' : 'higher'} than in the reference`);
  return notes;
}

/** A drawn frame against its reference frame. */
export async function frameFaceIssues(referenceUrl: string, frameUrl: string, frame: 'start' | 'end' = 'start'): Promise<FrameQcIssue[]> {
  const a = localPath(referenceUrl);
  const b = localPath(frameUrl);
  if (!a || !b) return [];
  const [ref, ours] = await Promise.all([detectFaces(a), detectFaces(b)]);
  return faceNotes(compareFaces([subject(ours)], [subject(ref)]), { ...FACE_LIMITS, sizeLo: FACE_LIMITS.frameLo, sizeHi: FACE_LIMITS.frameHi }).map((note) => ({ kind: 'other', severity: 'minor', frame, note }));
}

/** A clip against the same stretch of the reference. */
export async function clipFaceIssues(clipFile: string, referenceFile: string, refStartS: number, seconds: number): Promise<QcIssue[]> {
  const ref = await faceSamples(referenceFile, refStartS, seconds);
  if (ref.filter(Boolean).length < FACE_LIMITS.minShare * ref.length) return [];
  const ours = await faceSamples(clipFile, 0, seconds);
  return faceNotes(compareFaces(ours, ref)).map((note) => ({ kind: 'other', severity: 'minor', note, atS: null }));
}

/** Switch: SOCIAL_FACE_CHECK=off leaves the face notes out. */
export const faceCheckOn = () => (process.env.SOCIAL_FACE_CHECK ?? '').trim().toLowerCase() !== 'off';
