import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { CAPTION_PRESETS, type CaptionStyle } from '../domain/captions';
import { probeFrames, run as ffmpeg, type FfmpegError } from '../render/ffmpeg';
import { readText, type TextLine } from '../render/ocr';
import { matchIn, normText, TEXT_LIMITS, textLook, type TextLook } from './onScreenText';

/**
 * The reference's own spoken captions, measured — so a clone's captions
 * (UGC/VSL, text mode "captions") look and move like the reference's instead
 * of one preset for every video. Idea and method from
 * github.com/kelano86/reverse-video (measure.py captions_precise, strips.py).
 *
 *   find     OCR on frames twice a second; a line is a caption when it reads
 *            as the words SAID around that moment (the transcript), not just
 *            any text — titles and product print are not captions. Their
 *            place is the caption band.
 *   time     the band's pixel change at every frame finds each caption's
 *            first frame exactly; one OCR of the band per stretch between
 *            changes says what each caption holds.
 *   measure  words per caption, whether a caption builds up word by word,
 *            how early it shows against the voice, where it sits, its letter
 *            height, its case, its colours (onScreenText textLook), and how
 *            it enters: frame by frame, a pop grows, a fade brightens, a slide
 *            travels, a cut is there at once — and how many frames that takes.
 *
 * Null when the reference has no captions that follow its voice.
 */

export interface CaptionLook {
  /** Captions found (events after timing). */
  captions: number;
  wordsPerCaption: number;
  /** Share of captions that add a word to the one before (built up word by word). */
  buildShare: number;
  /** Seconds a caption shows before its first word is said (median; negative = after). */
  leadS: number;
  holdS: number;
  /** Line centre and capital height, fractions of the frame height. */
  y: number;
  height: number;
  /** Share of captions written in capitals. */
  upperShare: number;
  look: TextLook | null;
  animation: CaptionStyle['animation'];
  inMs: number | null;
  /** How the entrance was read on each caption checked (pop / fade / slide / cut / unclear). */
  entrances: Record<string, number>;
}

export const CAPTION_LIMITS = {
  /** Frames sampled to find the band. */
  findFps: 0.6,
  findMax: 30,
  /** A line read as a caption matches the words said around it this well… */
  match: 0.8,
  /** …within this window (seconds) round the frame. */
  before: 2,
  after: 1,
  /** At least this many frames carry a caption that follows the voice… */
  minFrames: 4,
  /** …and this share of the frames where someone speaks. */
  minShare: 0.25,
  /** A band change: a frame differing this much (0–255 mean) and this many times the usual… */
  changeMin: 3,
  changeTimes: 3,
  /** …and at most this many stretches read (the bar rises until it fits). */
  maxReads: 110,
  /** Two reads this alike (both ways) are one caption. */
  sameRead: 0.82,
  /** A plate covers at least this share of its caption's box (the rest is letters). */
  plateFill: 0.45,
  /** A pixel is part of the text when it differs from the frame before the caption by more than this (0–255). */
  textDiff: 28,
} as const;

type Word = { word: string; start: number; end: number };

/** A video's picture size, from ffmpeg's stream line. */
async function videoSize(file: string): Promise<{ w: number; h: number }> {
  const stderr = await ffmpeg(['-i', file]).catch((e: FfmpegError) => e.stderr ?? '');
  const m = /Video:.*?(\d{2,5})x(\d{2,5})/.exec(stderr);
  if (!m) throw new Error("The reference video's size could not be read.");
  // A phone video stored on its side plays turned (ffmpeg turns the frames before the filters see them).
  const turned = /rotate\s*:\s*-?(90|270)|rotation of -?(90|270)/.test(stderr);
  return turned ? { w: +m[2], h: +m[1] } : { w: +m[1], h: +m[2] };
}

async function framesAt(file: string, dir: string, vf: string, pattern = '%05d.jpg'): Promise<string[]> {
  await ffmpeg(['-i', file, '-vf', vf, '-q:v', '3', path.join(dir, pattern)]);
  return (await readdir(dir)).filter((f) => f.endsWith('.jpg')).sort().map((f) => path.join(dir, f));
}

/** The words said between two times, as letters. */
function lettersSaid(words: Word[], from: number, to: number): string {
  return normText(words.filter((w) => w.end >= from && w.start <= to).map((w) => w.word).join(''));
}

/** A caption's words matched in the transcript: how many, and when the first and last are said. */
export function matchCaption(letters: string, words: Word[], near: number): { count: number; first: number; last: number } | null {
  if (letters.length < 2) return null;
  let best: { count: number; first: number; last: number; score: number; off: number } | null = null;
  const cand = words.map((w, i) => ({ w, i })).filter(({ w }) => w.start >= near - 2 && w.start <= near + 1.5);
  for (const { i } of cand) {
    let acc = '';
    for (let j = i; j < words.length && j < i + 10; j++) {
      acc += normText(words[j].word);
      if (acc.length > letters.length * 1.3 + 2) break;
      if (acc.length < letters.length * 0.75) continue;
      const score = Math.min(matchIn(letters, acc), matchIn(acc, letters));
      const off = Math.abs(words[i].start - near);
      if (score >= 0.8 && (!best || score > best.score + 0.05 || (Math.abs(score - best.score) <= 0.05 && off < best.off))) {
        best = { count: j - i + 1, first: words[i].start, last: words[j].start, score, off };
      }
    }
  }
  return best && { count: best.count, first: best.first, last: best.last };
}

const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** Measure the reference's spoken captions. `words`: its transcript's word timings. */
export async function measureCaptionLook(video: string, words: Word[], log: (line: string) => void = console.log): Promise<CaptionLook | null> {
  const L = CAPTION_LIMITS;
  const said = words.filter((w) => w.word.trim());
  if (said.length < 4) return null;
  const { fps: rawFps, seconds } = await probeFrames(video);
  const fps = rawFps >= 10 && rawFps <= 120 ? rawFps : 30;
  if (!(seconds > 1)) return null;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'caplook-'));
  const t0 = Date.now();
  const debug = (what: string) => { if (process.env.CAPLOOK_DEBUG) log(`[captions:debug] ${((Date.now() - t0) / 1000).toFixed(1)} s ${what}`); };
  try {
    // ── find: which lines follow the voice, and where they sit ──
    const rate = Math.min(L.findFps, L.findMax / seconds);
    const findDir = path.join(dir, 'find');
    await mkdir(findDir);
    const found = await framesAt(video, findDir, `fps=${rate.toFixed(4)},scale=540:-2`);
    let speaking = 0;
    const synced: { t: number; line: TextLine }[] = [];
    for (const [i, f] of found.entries()) {
      const t = (i + 0.5) / rate;
      const talking = said.some((w) => w.start <= t + 0.5 && w.end >= t - 0.5);
      if (talking) speaking++;
      const lines = await readText(f);
      const window = lettersSaid(said, t - L.before, t + L.after);
      for (const line of lines) {
        const h = line.box.y1 - line.box.y0;
        const cx = (line.box.x0 + line.box.x1) / 2;
        const letters = normText(line.text);
        if (letters.length < 3 || h < 0.012 || h > TEXT_LIMITS.maxLine || Math.abs(cx - 0.5) > 0.25) continue;
        if (matchIn(letters, window) >= L.match) synced.push({ t, line });
      }
    }
    const syncedFrames = new Set(synced.map((s) => s.t)).size;
    debug(`find: ${found.length} frames, ${syncedFrames} with captions`);
    if (syncedFrames < L.minFrames || syncedFrames < L.minShare * Math.max(1, speaking)) {
      log(`[captions] no spoken captions in the reference (${syncedFrames} of ${speaking} speaking frames)`);
      return null;
    }
    // The band: lines near the usual caption place.
    const centre = median(synced.map((s) => (s.line.box.y0 + s.line.box.y1) / 2));
    const near = synced.filter((s) => Math.abs((s.line.box.y0 + s.line.box.y1) / 2 - centre) < 0.08);
    const hMed = median(near.map((s) => s.line.box.y1 - s.line.box.y0));
    const by0 = Math.max(0, Math.min(...near.map((s) => s.line.box.y0)) - 0.6 * hMed);
    const by1 = Math.min(1, Math.max(...near.map((s) => s.line.box.y1)) + 0.6 * hMed);
    const bandH = by1 - by0;

    // ── time: the band at every frame, grey and small (scaled down first: cropping the
    // full-size picture took 10 s on a 39 s reference) ──
    const crop = `crop=iw:trunc(ih*${bandH.toFixed(4)}/2)*2:0:trunc(ih*${by0.toFixed(4)}/2)*2`;
    const GW = 240;
    const raw = path.join(dir, 'band.gray');
    await ffmpeg(['-i', video, '-vf', `fps=${fps},scale=${GW}:-2:flags=fast_bilinear,${crop},format=gray`, '-f', 'rawvideo', raw]);
    const gray = await readFile(raw);
    // The crop's size as ffmpeg makes it: the picture scaled to GW wide (-2: even height), then trunc(ih·bandH/2)·2 high.
    const { w: vw, h: vh } = await videoSize(video);
    const scaledH = Math.round((GW * vh) / vw / 2) * 2;
    const gh = Math.max(2, Math.floor((scaledH * bandH) / 2) * 2);
    const frameBytes = GW * gh;
    const nFrames = Math.floor(gray.length / frameBytes);
    const frame = (k: number) => gray.subarray(Math.max(0, Math.min(nFrames - 1, k)) * frameBytes, (Math.max(0, Math.min(nFrames - 1, k)) + 1) * frameBytes);
    const diff: number[] = [0];
    for (let k = 1; k < nFrames; k++) {
      const a = frame(k - 1);
      const b = frame(k);
      let s = 0;
      for (let i = 0; i < frameBytes; i++) s += Math.abs(a[i] - b[i]);
      diff.push(s / frameBytes);
    }
    // Where the band changes: a frame that differs far more than its neighbourhood
    // (a new caption, a word added). One OCR per stretch between changes — not a
    // fixed rate (a fixed 6 a second took 3 min on a 39 s reference).
    const base = median(diff.slice(1));
    let floor = Math.max(L.changeMin, L.changeTimes * base);
    let cuts: number[] = [];
    for (let pass = 0; pass < 6; pass++) {
      cuts = [];
      for (let k = 1; k < nFrames; k++) {
        if (diff[k] < floor) continue;
        let peak = true;
        for (let j = Math.max(1, k - 2); j <= Math.min(nFrames - 1, k + 2); j++) if (diff[j] > diff[k] || (diff[j] === diff[k] && j < k)) peak = false;
        if (peak) cuts.push(k);
      }
      if (cuts.length <= L.maxReads) break;
      floor *= 1.5;
    }
    const edges = [0, ...cuts, nFrames];
    debug(`band: ${nFrames} frames, ${cuts.length} changes`);
    const stretches = edges.slice(0, -1).map((a, i) => ({ a, b: edges[i + 1] })).filter((x) => x.b - x.a >= 3);
    // The middle frame of each stretch, full colour, cropped to the band (frame numbers in a filter script: no command-line limit).
    const readDir = path.join(dir, 'read');
    await mkdir(readDir);
    const script = path.join(dir, 'select.txt');
    const mids = stretches.map((x) => Math.floor((x.a + x.b) / 2));
    await writeFile(script, `fps=${fps},select='${mids.map((m) => `eq(n\,${m})`).join('+')}',${crop},scale=600:-2`);
    // -filter_script: the bundled ffmpeg is 6.1 (no -/filter).
    await ffmpeg(['-i', video, '-filter_script:v', script, '-fps_mode', 'passthrough', '-q:v', '3', path.join(readDir, '%05d.jpg')]);
    const readFiles = (await readdir(readDir)).filter((x) => x.endsWith('.jpg')).sort().map((x) => path.join(readDir, x));
    type Run = { key: string; text: string; boxes: TextLine['box'][]; a: number; b: number };
    const runs: Run[] = [];
    // Two reads of one caption (OCR slips: "book mook", a stray "9") count as the same.
    const same = (p: string, q: string) => p === q || (p.length > 2 && q.length > 2 && Math.min(matchIn(p, q), matchIn(q, p)) >= L.sameRead);
    // The band barely different from the stretch before (the change was the picture moving, not
    // the caption): the same read, no OCR.
    const bandDiff = (p: number, q: number) => {
      const a = frame(p);
      const b = frame(q);
      let d = 0;
      for (let i = 0; i < frameBytes; i++) d += Math.abs(a[i] - b[i]);
      return d / frameBytes;
    };
    let lastLines: TextLine[] = [];
    let skipped = 0;
    for (const [i, file] of readFiles.entries()) {
      const x = stretches[i];
      if (!x) break;
      const unchanged = i > 0 && bandDiff(mids[i - 1], mids[i]) < Math.max(L.changeMin * 0.6, base * 1.2);
      if (unchanged) skipped++;
      const lines = unchanged ? lastLines : (await readText(file)).filter((l) => l.box.y1 - l.box.y0 >= 0.25 && normText(l.text).length >= 1);
      lastLines = lines;
      const key = normText(lines.map((l) => l.text).join(''));
      const r = runs[runs.length - 1];
      // The same caption either side of a change that was not a caption change (a camera move): one run.
      if (r && same(r.key, key)) {
        r.b = x.b;
        if (key.length > r.key.length) Object.assign(r, { key, text: lines.map((l) => l.text).join(' '), boxes: lines.map((l) => l.box) });
      } else runs.push({ key, text: lines.map((l) => l.text).join(' '), boxes: lines.map((l) => l.box), a: x.a, b: x.b });
    }
    for (let i = 0; i + 1 < runs.length; i++) runs[i].b = runs[i + 1].a;
    // Misreads between reads of one caption (a two-line caption read one line at a time,
    // "I'VE EVER ATTEMPTED" / "ATTEMPTED TO PUT TOGETHER"): a run whose text sits inside its
    // neighbour's, without being its start (a build-up adds words at the END), joins it;
    // so does a short run between two reads of one caption.
    const inside = (p: string, q: string) => p.length >= 3 && q.length > p.length && matchIn(p, q) >= L.sameRead;
    for (let changed = true; changed; ) {
      changed = false;
      for (let i = 0; i < runs.length && !changed; i++) {
        const x = runs[i];
        const prev = runs[i - 1];
        const next = runs[i + 1];
        const short = x.b - x.a < fps * 0.35;
        if (prev && next && short && same(prev.key, next.key)) {
          prev.b = next.b;
          if (next.key.length > prev.key.length) Object.assign(prev, { key: next.key, text: next.text, boxes: next.boxes });
          runs.splice(i, 2);
          changed = true;
        } else if (next && inside(x.key, next.key) && !next.key.startsWith(x.key)) {
          next.a = x.a;
          runs.splice(i, 1);
          changed = true;
        } else if (prev && inside(x.key, prev.key)) {
          prev.b = x.b;
          runs.splice(i, 1);
          changed = true;
        }
      }
    }
    debug(`read: ${readFiles.length} stretches (${skipped} unchanged) → ${runs.length} runs: ${runs.map((x) => `${(x.a / fps).toFixed(2)} ${x.key.slice(0, 18)}`).join(' | ')}`);

    // ── measure ──
    type Ev = { start: number; end: number; key: string; text: string; boxes: TextLine['box'][]; fa: number; fb: number; words: number | null; first: number | null; last: number | null; builds: boolean };
    const events: Ev[] = [];
    let prevKey = '';
    let prevEnd = -9;
    for (const r of runs) {
      if (!r.key) {
        prevKey = '';
        continue;
      }
      const start = r.a / fps;
      const end = r.b / fps;
      const m = matchCaption(r.key, said, start);
      const builds = Boolean(prevKey && r.key.startsWith(prevKey) && r.key.length > prevKey.length && start - prevEnd < 0.12);
      events.push({ start, end, key: r.key, text: r.text, boxes: r.boxes, fa: r.a, fb: r.b, words: m?.count ?? null, first: m?.first ?? null, last: m?.last ?? null, builds });
      prevKey = r.key;
      prevEnd = end;
    }
    // Only captions that are words said (screen text in the band is left out), and not held for ages (a title).
    const caps = events.filter((e) => e.words != null && e.end - e.start <= 6);
    if (caps.length < 3) {
      log(`[captions] the band's text did not follow the voice closely enough (${caps.length} captions matched)`);
      return null;
    }
    // A caption is a run of build-ups; its length is its last event's words.
    const groups: Ev[][] = [];
    for (const e of caps) {
      const g = groups[groups.length - 1];
      if (g && e.builds && g[g.length - 1].fb >= e.fa - 1) g.push(e);
      else groups.push([e]);
    }
    const wordsPerCaption = Math.max(1, Math.min(8, Math.round(median(groups.map((g) => g[g.length - 1].words!)))));
    const buildShare = caps.filter((e) => e.builds).length / caps.length;
    const leads = groups.map((g) => g[0].first != null ? g[0].first - g[0].start : NaN).filter(Number.isFinite);
    const leadS = leads.length ? +median(leads).toFixed(3) : 0;
    const holdS = +median(groups.map((g) => g[g.length - 1].end - g[0].start)).toFixed(2);
    const allBoxes = caps.flatMap((e) => e.boxes);
    const y = +(by0 + median(allBoxes.map((b) => (b.y0 + b.y1) / 2)) * bandH).toFixed(4);
    const height = +(median(allBoxes.map((b) => b.y1 - b.y0)) * bandH * TEXT_LIMITS.cap).toFixed(4);
    const letters = (s: string) => s.replace(/[^\p{L}]/gu, '');
    const cased = caps.filter((e) => letters(e.text).length >= 2);
    const upperShare = cased.length ? cased.filter((e) => letters(e.text) === letters(e.text).toUpperCase()).length / cased.length : 0;

    // Colours: the full frame in the middle of the longest captions, the caption's lines there.
    const looks: TextLook[] = [];
    const behind: number[] = [];
    const extremes: ({ colour: string; contrast: number } | null)[] = [];
    for (const e of [...caps].sort((a, b) => b.end - b.start - (a.end - a.start)).slice(0, 6)) {
      const still = path.join(dir, `look-${looks.length}.png`);
      await ffmpeg(['-ss', ((e.start + e.end) / 2).toFixed(3), '-i', video, '-frames:v', '1', still]);
      const lines = (await readText(still)).filter((l) => (l.box.y0 + l.box.y1) / 2 >= by0 && (l.box.y0 + l.box.y1) / 2 <= by1);
      const look = (await textLook(still, lines).catch(() => null)) ?? {};
      // A plate fills the caption's box; a soft shadow only darkens round the letters
      // (Ginzan: white serif text with a shadow read as a brown plate).
      if (look.textPlate && (await plateShare(still, lines, look.textPlate)) < L.plateFill) delete look.textPlate;
      looks.push(look);
      const back = await surroundLuma(still, lines);
      behind.push(back);
      extremes.push(await fillByExtremes(still, lines, back));
    }
    debug(`looks: ${looks.map((l, i) => `${JSON.stringify(l)} extreme ${JSON.stringify(extremes[i])} behind ${behind[i].toFixed(0)}`).join(' ; ')}`);
    // A caption is made to be read: of the colours read on each frame, the letters are the one
    // that stands out most from the picture behind (Ginzan: over a mid-brown table its white
    // letters were read as their brown shadow on 4 of 6 frames, white on the 2 darkest).
    // The letters are the lightest or the darkest pixels in the caption's box, whichever stands
    // further from the picture behind; voted across frames, each weighted by how far it stands out.
    const picks = extremes.filter((x): x is { colour: string; contrast: number } => Boolean(x));
    const support = (c: string) => picks.filter((y) => colourDist(c, y.colour) < 60).reduce((n, y) => n + y.contrast, 0);
    const extremeColour = [...picks].sort((p, q) => support(q.colour) - support(p.colour))[0]?.colour;
    // A plate or an outline is part of the style only when most frames show it (dark picture behind read as a plate on 2 of 6).
    const most = (k: 'textOutline' | 'textPlate') => {
      const vals = looks.map((l) => l[k]).filter(Boolean) as string[];
      if (vals.length * 2 <= looks.length) return undefined;
      return [...vals].sort((p, q) => vals.filter((v) => colourDist(v, q) < 60).length - vals.filter((v) => colourDist(v, p) < 60).length)[0];
    };
    const textOutline = most('textOutline');
    const textPlate = most('textPlate');
    // With an outline or a plate, the reader of those (onScreenText.textLook) also knows the fill; else the extremes do.
    const fromLook = textOutline || textPlate ? most('textColour' as 'textOutline') : undefined;
    const look: TextLook | null = looks.length ? { textColour: fromLook ?? extremeColour, textOutline, textPlate } : null;

    // How a caption enters, frame by frame, on the captions that start fresh (not a build-up).
    const entrances: Record<string, number> = {};
    const lengths: number[] = [];
    for (const g of groups.slice(0, 12)) {
      const e = g[0];
      const kind = entranceOf(frame, GW, gh, e.fa, Math.min(e.fb - 1, e.fa + Math.round(fps * 0.4)), L.textDiff);
      entrances[kind.kind] = (entrances[kind.kind] ?? 0) + 1;
      if (kind.frames != null && kind.kind !== 'cut' && kind.kind !== 'unclear') lengths.push(kind.frames);
    }
    const ranked = Object.entries(entrances).filter(([k]) => k !== 'unclear').sort((a, b) => b[1] - a[1]);
    const top = ranked[0]?.[0] ?? 'cut';
    const animation: CaptionStyle['animation'] = top === 'pop' ? 'word-pop' : top === 'fade' ? 'fade' : top === 'slide' ? 'slide-up' : 'none';
    const inMs = lengths.length && animation !== 'none' ? Math.round((median(lengths) / fps) * 1000) : null;

    const result: CaptionLook = {
      captions: caps.length,
      wordsPerCaption,
      buildShare: +buildShare.toFixed(2),
      leadS,
      holdS,
      y,
      height,
      upperShare: +upperShare.toFixed(2),
      look,
      animation,
      inMs,
      entrances,
    };
    log(`[captions] ${JSON.stringify(result)}`);
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * One caption's entrance, from the grey band frames: the frame before it (the
 * background), the settled caption a little later, and the frames between.
 *   cut    settled on its first frame
 *   pop    the first frames' text is narrower than settled (it grows)
 *   slide  the first frames' text sits off its settled line
 *   fade   same size and place, fainter
 * `unclear` when the picture behind moves too much to tell.
 */
export function entranceOf(frame: (k: number) => Uint8Array, w: number, h: number, start: number, settledAt: number, textDiff: number): { kind: 'cut' | 'pop' | 'slide' | 'fade' | 'unclear'; frames: number | null } {
  if (settledAt <= start + 1) return { kind: 'unclear', frames: null };
  const bg = frame(start - 1);
  const settled = frame(settledAt);
  const mask = new Uint8Array(w * h);
  let on = 0;
  let off = 0;
  let offDiff = 0;
  for (let i = 0; i < w * h; i++) {
    if (Math.abs(settled[i] - bg[i]) > textDiff) {
      mask[i] = 1;
      on++;
    } else {
      off++;
      offDiff += Math.abs(settled[i] - bg[i]);
    }
  }
  if (on < 20 || (off && offDiff / off > 8)) return { kind: 'unclear', frames: null };
  const shape = (img: Uint8Array) => {
    let x0 = w, x1 = -1, ys = 0, n = 0, energy = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (Math.abs(img[i] - bg[i]) > textDiff) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        ys += y;
        n++;
      }
      if (mask[i]) energy += Math.abs(img[i] - bg[i]);
    }
    return { width: x1 >= x0 ? x1 - x0 + 1 : 0, cy: n ? ys / n : h / 2, n, energy };
  };
  const ref = shape(settled);
  // Frames until the picture is the settled caption (within 30% of the change it makes).
  let frames = 0;
  const full = ref.energy;
  for (let k = start; k < settledAt; k++) {
    const img = frame(k);
    let d = 0;
    for (let i = 0; i < w * h; i++) if (mask[i]) d += Math.abs(img[i] - settled[i]);
    if (d <= 0.3 * full) break;
    frames++;
  }
  if (frames === 0) return { kind: 'cut', frames: 0 };
  const first = shape(frame(start));
  if (first.n < 5) return { kind: 'fade', frames };
  if (ref.width && first.width < 0.85 * ref.width) return { kind: 'pop', frames };
  if (Math.abs(first.cy - ref.cy) > 0.12 * h) return { kind: 'slide', frames };
  if (first.energy < 0.75 * full) return { kind: 'fade', frames };
  return { kind: 'cut', frames: 0 };
}

function colourDist(a: string, b: string): number {
  const p = (h: string) => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(h); return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [0, 0, 0]; };
  const x = p(a), y = p(b);
  return (Math.abs(x[0] - y[0]) + Math.abs(x[1] - y[1]) + Math.abs(x[2] - y[2])) / 3;
}

/** Median brightness of the ring just outside the lines' boxes (half a line high): the picture behind the caption. */
async function surroundLuma(file: string, lines: TextLine[]): Promise<number> {
  if (!lines.length) return 128;
  const { data, info } = await sharp(file).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const vals: number[] = [];
  const x0 = Math.min(...lines.map((l) => l.box.x0)), x1 = Math.max(...lines.map((l) => l.box.x1));
  const y0 = Math.min(...lines.map((l) => l.box.y0)), y1 = Math.max(...lines.map((l) => l.box.y1));
  const pad = (y1 - y0) / lines.length / 2;
  const inside = (x: number, y: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  for (let y = Math.max(0, y0 - pad); y <= Math.min(1, y1 + pad); y += 1 / H) {
    for (let x = Math.max(0, x0 - pad); x <= Math.min(1, x1 + pad); x += 2 / W) {
      if (inside(x, y)) continue;
      const i = (Math.min(H - 1, Math.floor(y * H)) * W + Math.min(W - 1, Math.floor(x * W))) * 3;
      vals.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    }
  }
  return vals.length ? median(vals) : 128;
}

/**
 * The caption's letter colour on one frame: the mean of the lightest 8% or of the darkest 8%
 * of the pixels in its boxes — whichever is further from the picture behind (`behind`, luma).
 */
async function fillByExtremes(file: string, lines: TextLine[], behind: number): Promise<{ colour: string; contrast: number } | null> {
  if (!lines.length) return null;
  const { data, info } = await sharp(file).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const px: [number, number, number, number][] = [];
  for (const l of lines) {
    for (let y = Math.floor(l.box.y0 * info.height); y < Math.ceil(l.box.y1 * info.height); y++) {
      for (let x = Math.floor(l.box.x0 * info.width); x < Math.ceil(l.box.x1 * info.width); x++) {
        const i = (y * info.width + x) * 3;
        px.push([0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2], data[i], data[i + 1], data[i + 2]]);
      }
    }
  }
  if (px.length < 50) return null;
  px.sort((a, b) => a[0] - b[0]);
  const k = Math.max(5, Math.floor(px.length * 0.08));
  const mean = (xs: typeof px) => [1, 2, 3].map((c) => xs.reduce((n, p) => n + p[c], 0) / xs.length);
  const dark = mean(px.slice(0, k));
  const light = mean(px.slice(-k));
  const lum = (c: number[]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  const dl = Math.abs(lum(light) - behind);
  const dd = Math.abs(lum(dark) - behind);
  const c = dl >= dd ? light : dark;
  const hex = '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
  return { colour: hex, contrast: Math.max(dl, dd) };
}

/** Share of the pixels inside the lines' boxes within 60 (summed RGB distance /3) of the plate colour. */
async function plateShare(file: string, lines: TextLine[], plate: string): Promise<number> {
  const { data, info } = await sharp(file).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(plate);
  if (!m || !lines.length) return 0;
  const p = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
  let n = 0;
  let near = 0;
  for (const l of lines) {
    for (let y = Math.floor(l.box.y0 * info.height); y < Math.ceil(l.box.y1 * info.height); y++) {
      for (let x = Math.floor(l.box.x0 * info.width); x < Math.ceil(l.box.x1 * info.width); x++) {
        const i = (y * info.width + x) * 3;
        n++;
        if ((Math.abs(data[i] - p[0]) + Math.abs(data[i + 1] - p[1]) + Math.abs(data[i + 2] - p[2])) / 3 < 60) near++;
      }
    }
  }
  return n ? near / n : 0;
}

const luma = (hex: string) => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  return m ? 0.299 * parseInt(m[1], 16) + 0.587 * parseInt(m[2], 16) + 0.114 * parseInt(m[3], 16) : 255;
};

/** The clone's caption style from the reference's measured look (base: the default preset's font). */
export function captionStyleFromLook(look: CaptionLook, base: CaptionStyle = CAPTION_PRESETS[0].style): CaptionStyle {
  const c = look.look ?? {};
  const style: CaptionStyle = {
    ...base,
    case: look.upperShare >= 0.8 ? 'upper' : 'original',
    animation: look.animation,
    wordsPerCaption: look.wordsPerCaption,
    build: look.buildShare >= 0.5 && look.wordsPerCaption > 1,
    y: look.y,
    height: look.height,
    leadS: Math.max(-0.5, Math.min(0.5, look.leadS)),
    ...(look.inMs != null ? { inMs: Math.max(0, Math.min(600, look.inMs)) } : {}),
  };
  if (c.textPlate) {
    const light = luma(c.textPlate) > 128;
    return { ...style, treatment: light ? 'white-box' : 'black-box', background: c.textPlate, fill: c.textColour ?? (light ? '#000000' : '#FFFFFF'), outline: 'transparent' };
  }
  const fill = c.textColour ?? '#FFFFFF';
  // White letters with no plate and no outline: the plain phone-video caption (soft shadow, regular weight).
  if (!c.textOutline && luma(fill) > 200) return { ...style, treatment: 'soft-shadow', fill, outline: 'transparent', background: 'transparent' };
  const yellow = /^#?F[0-9A-F]D[0-9A-F]/i.test(fill) || (luma(fill) > 150 && parseInt(fill.slice(5, 7), 16) < 120);
  return { ...style, treatment: yellow ? 'yellow-stroke' : 'white-stroke', fill, outline: c.textOutline ?? '#000000', background: 'transparent' };
}

/**
 * Measure a project's reference captions once and keep the result in its
 * analysis (analysis.captionLook: the look, or null when it has no spoken
 * captions). Only for projects whose text mode is captions (UGC/VSL); Social
 * copies the reference's on-screen text instead. Never throws.
 */
const measuring = new Map<string, Promise<CaptionLook | null>>();
export function measureProjectCaptions(id: string, log: (line: string) => void = console.log): Promise<CaptionLook | null> {
  // One measurement per project at a time (the background one and the editor's may meet).
  let job = measuring.get(id);
  if (!job) {
    job = measureOnce(id, log).finally(() => measuring.delete(id));
    measuring.set(id, job);
  }
  return job;
}

async function measureOnce(id: string, log: (line: string) => void): Promise<CaptionLook | null> {
  const { db } = await import('../db');
  const { socialProjects } = await import('../db/schema');
  const { eq, sql } = await import('drizzle-orm');
  const { localPath } = await import('../storage');
  try {
    const [p] = await db.select().from(socialProjects).where(eq(socialProjects.id, id));
    if (!p || p.textMode !== 'captions' || !p.referenceVideoUrl) return null;
    const stored = (p.analysis as { captionLook?: CaptionLook | null } | null) ?? null;
    if (stored && 'captionLook' in stored) return stored.captionLook ?? null;
    const words = (p.referenceTranscript as { words?: Word[] } | null)?.words ?? [];
    const video = localPath(p.referenceVideoUrl);
    if (!video) return null;
    const look = await measureCaptionLook(video, words, log);
    // jsonb_set: written into the analysis without overwriting what else changed meanwhile.
    await db
      .update(socialProjects)
      .set({ analysis: sql`jsonb_set(coalesce(${socialProjects.analysis}, '{}'::jsonb), '{captionLook}', ${JSON.stringify(look)}::jsonb)` })
      .where(eq(socialProjects.id, id));
    return look;
  } catch (err) {
    log(`[captions] project ${id}: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

/** The caption style a clone starts with: copied from its reference's captions when measured, else the default preset. */
export function captionStyleForProject(analysis: unknown): CaptionStyle {
  const look = (analysis as { captionLook?: CaptionLook | null } | null)?.captionLook;
  return look ? captionStyleFromLook(look) : CAPTION_PRESETS[0].style;
}
