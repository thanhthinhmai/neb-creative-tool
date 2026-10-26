import { createHash, randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { run, frameSize } from './ffmpeg';

/**
 * Real media files for the mock providers.
 *
 * Until now the mocks returned `mock://frame/…` — a string, not a file. That is
 * fine for exercising the queue and the ledger, and useless the moment anything
 * has to actually READ the media: the renderer cannot concatenate a URL scheme,
 * and nobody could check whether the captions line up with the audio without
 * paying a video vendor first.
 *
 * So `MOCK_MEDIA=real` makes the mocks emit genuine PNG and MP4 files. They are
 * obviously synthetic — flat colour blocks with the segment label burned in —
 * which is the point: unmistakably not real footage, but real enough that every
 * downstream stage runs for real.
 *
 * Off by default, because generating them costs an ffmpeg spawn per clip and
 * the test suites run constantly.
 */
export function mockMediaIsReal(): boolean {
  return process.env.MOCK_MEDIA === 'real';
}

/**
 * A unique scratch path per call.
 *
 * This used to be keyed on Date.now(), which collides: the orchestrator runs 6
 * video jobs concurrently and several land in the same millisecond, so two
 * clips wrote to one temp file and ffmpeg read a half-overwritten PNG
 * ("Invalid PNG signature"). Every clip in the run failed.
 */
function tmp(suffix: string): string {
  return path.join(os.tmpdir(), `creative-${process.pid}-${randomUUID()}-${suffix}`);
}

/** Deterministic hue so each distinct prompt gets its own colour. */
function colourFor(seed: string): string {
  const h = createHash('sha1').update(seed).digest();
  // Keep it mid-tone: burned white captions must stay readable on top.
  const r = 60 + (h[0] % 120);
  const g = 60 + (h[1] % 120);
  const b = 60 + (h[2] % 120);
  return `0x${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

/** Escape for an ffmpeg filter argument. */
function esc(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\\\'");
}

export async function makeImage(args: {
  seed: string;
  aspectRatio: string;
  label: string;
}): Promise<Buffer> {
  const { w, h } = frameSize(args.aspectRatio);
  const out = tmp('img.png');
  const colour = colourFor(args.seed);
  const label = esc(args.label.slice(0, 40));

  // drawtext needs a usable font. It works on this build, but a missing font is
  // a plausible failure on another machine and a placeholder is not worth
  // failing a run over — fall back to the bare colour block.
  const withText = [
    '-f',
    'lavfi',
    '-i',
    `color=c=${colour}:s=${w}x${h}:d=1`,
    '-vf',
    `drawtext=text='${label}':fontcolor=white@0.85:fontsize=${Math.round(w / 16)}:x=(w-text_w)/2:y=(h-text_h)/2`,
    '-frames:v',
    '1',
    '-update',
    '1',
    out,
  ];
  const plain = ['-f', 'lavfi', '-i', `color=c=${colour}:s=${w}x${h}:d=1`, '-frames:v', '1', '-update', '1', out];

  try {
    await run(withText);
  } catch {
    await run(plain);
  }
  const buf = await readFile(out);
  await unlink(out).catch(() => {});
  return buf;
}

export async function makeClip(args: {
  image: Buffer;
  seconds: number;
  aspectRatio: string;
}): Promise<Buffer> {
  const { w, h } = frameSize(args.aspectRatio);
  const src = tmp('src.png');
  const out = tmp('clip.mp4');

  const { writeFile } = await import('node:fs/promises');
  await writeFile(src, args.image);

  try {
    await run([
      '-loop',
      '1',
      '-i',
      src,
      '-t',
      String(args.seconds),
      // A slow push, so it is visibly moving footage rather than a still — the
      // renderer concat and trim behave differently on a real video stream.
      '-vf',
      `scale=${w * 1.1}:${h * 1.1},zoompan=z='min(zoom+0.0008,1.1)':d=${Math.round(args.seconds * 30)}:s=${w}x${h}:fps=30,format=yuv420p`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-r',
      '30',
      out,
    ]);
    return await readFile(out);
  } finally {
    await unlink(src).catch(() => {});
    await unlink(out).catch(() => {});
  }
}
