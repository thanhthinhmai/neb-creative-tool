/**
 * Prove the renderer actually does what it claims. Run: npm run verify:render
 *
 * Two things are worth asserting and neither is visible from a file listing:
 *
 *   1. The video matches the audio master. The whole architecture rests on the
 *      voiceover being the source of truth, so a render that drifts is a broken
 *      product even if the file plays.
 *   2. The captions are really burned in. `subtitles=` failing silently — a bad
 *      path, a missing font, libass not compiled in — produces a perfectly
 *      valid MP4 with no captions on it, and nothing in the logs says so.
 *
 * The caption check measures bright pixels in the caption band at the middle of
 * several words, because the placeholder clips are flat mid-tone colour and
 * never produce them on their own.
 */
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { runs, projects } from '../lib/db/schema';
import { localPath } from '../lib/storage';
import { probeDuration, frameSize } from '../lib/render/ffmpeg';
import { buildAss } from '../lib/render/captions';
import { CAPTION_PRESETS, type CaptionStyle } from '../lib/domain/captions';
import { safeZone } from '../lib/domain/safeZone';
import type { WordTiming } from '../lib/domain/types';

import { execFile } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';

/** Bright pixels in a crop, read as raw grayscale so no PNG decoder is needed. */
function brightPixels(
  file: string,
  at: number,
  width: number,
  band: { y: number; height: number },
): Promise<number> {
  return new Promise((resolve) => {
    const child = execFile(
      ffmpegPath as unknown as string,
      ['-hide_banner','-nostdin','-ss',at.toFixed(3),'-i',file,
       '-vf',`crop=${width}:${band.height}:0:${band.y},format=gray`,
       '-frames:v','1','-f','rawvideo','-'],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
      () => {},
    );
    let bright = 0;
    child.stdout?.on('data', (b: Buffer) => {
      for (const v of b) if (v > 220) bright++;
    });
    child.on('close', () => resolve(bright));
  });
}

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

async function main() {
  // ── The ASS itself, no I/O ───────────────────────────────────────────────
  console.log('\n── caption file ──');
  const words: WordTiming[] = [
    { word: 'How', start: 0, end: 0.24 },
    { word: 'does', start: 0.3, end: 0.42 },
    { word: 'coffee.', start: 0.5, end: 1.0 },
  ];
  const ass = buildAss({ style: CAPTION_PRESETS[0].style, words, width: 1080, height: 1920 });
  const dialogue = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));

  check('one event per word', dialogue.length === words.length, `${dialogue.length}`);
  check('play resolution matches the frame', ass.includes('PlayResX: 1080') && ass.includes('PlayResY: 1920'));
  check('terminal punctuation is stripped, as on canvas', dialogue[2].endsWith('coffee'));
  check('timecodes are ASS h:mm:ss.cc', /0:00:00\.00,0:00:00\.24/.test(dialogue[0]), dialogue[0].slice(0, 40));

  const boxed = buildAss({
    style: { ...CAPTION_PRESETS[0].style, treatment: 'black-box' },
    words,
    width: 1080,
    height: 1920,
  });
  check('a box treatment uses BorderStyle 3, an outline uses 1', /,3,\d/.test(boxed.split('\n').find((l) => l.startsWith('Style:'))!) && /,1,\d/.test(ass.split('\n').find((l) => l.startsWith('Style:'))!));

  // A zero-length word would be dropped silently by libass.
  const zero = buildAss({
    style: CAPTION_PRESETS[0].style,
    words: [{ word: 'x', start: 1, end: 1 }],
    width: 540,
    height: 960,
  });
  const line = zero.split('\n').find((l) => l.startsWith('Dialogue:'))!;
  check('a zero-length word still gets a visible span', !line.includes('0:00:01.00,0:00:01.00'), line.slice(0, 46));

  // \move is absolute. It was \move(0,20,0,0,…), which parked every slide-up
  // word at the top-left corner of the export.
  const slide = buildAss({
    style: { ...CAPTION_PRESETS[0].style, animation: 'slide-up' },
    words,
    width: 1080,
    height: 1920,
  });
  const move = /\\move\((\d+),(\d+),(\d+),(\d+),/.exec(slide)!;
  check(
    'slide-up moves at the caption anchor, not the corner',
    Boolean(move) && +move[1] === 540 && +move[3] === 540 && +move[2] - +move[4] === 20 && +move[4] > 1000,
    move?.[0],
  );

  const headed = buildAss({
    style: CAPTION_PRESETS[0].style,
    words,
    width: 1080,
    height: 1920,
    headline: { text: 'Sleep {better} tonight' },
    durationS: 42.31,
  });
  const head = headed.split('\n').find((l) => l.includes(',Head,,'));
  check(
    'a headline is one top-centred event for the whole ad',
    Boolean(head) &&
      head!.includes('0:00:00.00,0:00:42.31') &&
      // Alignment 8 (top centre); margins from the safe zone (lib/domain/safeZone.ts).
      /Style: Head,.*,8,86,86,230,1$/m.test(headed) &&
      !head!.includes('{better}'),
    head?.slice(0, 60),
  );
  check('no headline, no Head event', !ass.includes(',Head,,'));

  // ── An actual render ─────────────────────────────────────────────────────
  console.log('\n── rendered output ──');
  // The newest export of a run that HAS a voiceover: the caption checks below
  // sample spoken words, and a Social clone has none (music + on-screen text),
  // so picking it made this report "no captions" for a video that has none.
  // At 1x as well — the word timings are 1x, a sped-up export is not.
  const [project] = await db
    .select({ runId: projects.runId, exportUrl: projects.exportUrl, style: projects.captionStyle })
    .from(projects)
    .innerJoin(runs, eq(runs.id, projects.runId))
    .where(
      and(
        isNotNull(projects.exportUrl),
        sql`jsonb_array_length(coalesce(${runs.words}, '[]'::jsonb)) > 0`,
        sql`coalesce(${projects.exportSpeed}, 1) = 1`,
      ),
    )
    .orderBy(desc(projects.updatedAt))
    .limit(1);

  const exported = project?.exportUrl ? localPath(project.exportUrl) : null;
  if (!exported) {
    console.log('SKIP  no rendered run yet — run: npm run render');
    console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
    process.exitCode = failures === 0 ? 0 : 1;
    return;
  }

  const [runRow] = await db.select().from(runs).where(eq(runs.id, project!.runId));
  const videoS = await probeDuration(exported);
  const audioS = runRow?.audioSeconds ?? 0;
  check(
    'the video matches the audio master',
    Math.abs(videoS - audioS) < 0.35,
    `video ${videoS.toFixed(2)}s vs audio ${audioS.toFixed(2)}s`,
  );

  // ── Are the captions really on the pixels? ───────────────────────────────
  //
  // Measured, not hashed. The first version of this check rendered the frame
  // twice — once as exported, once with the subtitle track re-applied — and
  // required the two to be identical. That never holds: drawing anti-aliased
  // text over itself changes the edge pixels, so the check failed on a
  // perfectly correct export.
  //
  // What actually distinguishes "captioned" from "not" is bright pixels in the
  // caption band, which the placeholder clips (mid-tone flat colour) never have.
  const { w, h } = frameSize(runRow.aspectRatio);
  const runWords = (runRow.words ?? []) as WordTiming[];

  // Sample the MIDDLE of several words. Between words there is legitimately
  // nothing on screen — a sample landing in a 60ms gap would look like failure.
  const samples = [0.15, 0.4, 0.65, 0.9]
    .map((f) => runWords[Math.floor(runWords.length * f)])
    .filter(Boolean)
    .map((word) => ({ word: word.word, at: (word.start + word.end) / 2 }));

  // The preset caption's line ends at the bottom of the safe zone (lib/domain/safeZone.ts).
  const captionBottom = 1 - safeZone(w, h).bottom;
  const band = { y: Math.round(h * (captionBottom - 0.06)), height: Math.round(h * 0.16) };
  const litted: string[] = [];

  for (const s of samples) {
    const bright = await brightPixels(exported, s.at, w, band);
    if (bright > 400) litted.push(`${s.word}@${s.at.toFixed(1)}s`);
  }

  check(
    'captions are burned into the export',
    litted.length > 0,
    litted.length ? litted.join(' ') : `no bright pixels in the caption band at ${samples.length} sampled words`,
  );
  check(
    'captions appear throughout, not only at the start',
    litted.length >= Math.min(2, samples.length),
    `${litted.length}/${samples.length} sampled words visible`,
  );

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .catch((e) => {
    console.error(`\n${e instanceof Error ? e.message : e}\n`);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
