/**
 * How well the Social shot cutter finds cuts behind transitions — before and
 * after lib/social/transitions.ts — on samples with a known answer, after
 * rea-video's scripts/bench_transitions.py (github.com/JuneYaooo/rea-video,
 * Apache-2.0).
 *
 *   npx tsx --env-file=.env.local scripts/bench-transitions.ts [--pairs 2] [--out bench.json] [reference.mp4 ...]
 *
 * Steady 1.5 s stretches are taken from the middle of long shots of the
 * reference videos (the files given, else every Social reference in the
 * database), joined two by two with each transition at 0.3 / 0.6 / 1.0 s:
 * ffmpeg's xfade family, a plain hard cut, and two social-edit cuts made here —
 * a flash cut (the picture burns bright either side of the cut) and a blur cut
 * (it smears out and back). A sample is FOUND when the cutter reports exactly
 * one cut and it falls inside the transition (±0.2 s). NEGATIVES are 3 s
 * stretches with no cut in them: every cut reported there is a false one.
 *
 * Writes nothing outside a temp folder (and --out). Run it after changing
 * lib/social/video.ts or lib/social/transitions.ts.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isNotNull } from 'drizzle-orm';
import { probeDuration, run as ffmpeg } from '../lib/render/ffmpeg';
import { cutTimes, findShots, shotsFromCuts, transitionTrack } from '../lib/social/video';
import { describeCuts, flashInShot, gradualCuts, mixCuts } from '../lib/social/transitions';

const FAMILIES: Record<string, string[]> = {
  cut: ['hardcut'],
  fade: ['fade', 'fadeblack', 'fadegrays', 'fadefast', 'fadeslow', 'dissolve'],
  flash: ['fadewhite', 'flashcut'],
  wipe: ['wipeleft', 'wiperight', 'wipeup', 'wipedown', 'wipetl', 'wipebr', 'diagtl', 'circleopen', 'circleclose', 'rectcrop', 'circlecrop', 'vertopen', 'horzclose', 'radial', 'hlslice', 'vuslice'],
  slide: ['slideleft', 'slideright', 'slideup', 'slidedown', 'coverleft', 'coverup', 'revealleft', 'revealdown', 'smoothleft', 'smoothup'],
  zoom: ['zoomin', 'squeezeh', 'squeezev'],
  blur: ['hblur', 'pixelize', 'distance', 'blurcut'],
  wind: ['hlwind', 'vuwind'],
};
const DURATIONS = [0.3, 0.6, 1.0];
const CLIP_S = 1.5;
const W = 540;
const H = 960;
const NORM = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p`;
const ENC = ['-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20'];

function args() {
  const a = process.argv.slice(2);
  const opt = (name: string) => {
    const i = a.indexOf(name);
    if (i < 0) return null;
    const v = a[i + 1];
    a.splice(i, 2);
    return v;
  };
  const pairs = Number(opt('--pairs') ?? 2);
  const out = opt('--out');
  const rawNegatives = Number(opt('--raw-negatives') ?? 0);
  return { pairs, out, rawNegatives, files: a };
}

async function referenceFiles(given: string[]): Promise<string[]> {
  if (given.length) return given;
  const { db } = await import('../lib/db');
  const { socialProjects } = await import('../lib/db/schema');
  const { localPath } = await import('../lib/storage');
  const rows = await db.selectDistinct({ url: socialProjects.referenceVideoUrl }).from(socialProjects).where(isNotNull(socialProjects.referenceVideoUrl));
  return rows.map((r) => (r.url ? localPath(r.url) : null)).filter((f): f is string => Boolean(f));
}

/** Steady stretches from the middle of long shots: `len` seconds each, from as many shots as there are. */
async function stretches(files: string[], len: number, dir: string, tag: string): Promise<string[]> {
  const out: string[] = [];
  for (const file of files) {
    const dur = await probeDuration(file).catch(() => 0);
    if (!(dur > 0)) continue;
    const { shots } = await findShots(file, dur, { transitions: true });
    for (const s of shots) {
      if (s.endS - s.startS < len + 0.5) continue;
      const from = s.startS + (s.endS - s.startS - len) / 2;
      const f = path.join(dir, `${tag}-${out.length}.mp4`);
      await ffmpeg(['-ss', from.toFixed(3), '-t', len.toFixed(3), '-i', file, '-vf', NORM, ...ENC, '-y', f]);
      out.push(f);
    }
  }
  return out;
}

/** A joined with B by `kind` over `d` seconds; returns the stretch the transition covers. */
async function join(a: string, b: string, kind: string, d: number, out: string): Promise<{ from: number; to: number }> {
  if (kind === 'hardcut') {
    await ffmpeg(['-i', a, '-i', b, '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', ...ENC, '-y', out]);
    return { from: CLIP_S, to: CLIP_S };
  }
  if (kind === 'flashcut' || kind === 'blurcut') {
    // The last d/2 of A and the first d/2 of B burn bright (or smear), peaking at the cut.
    const h = (d / 2).toFixed(3);
    const st = (CLIP_S - d / 2).toFixed(3);
    if (kind === 'blurcut') {
      // gblur's sigma is not an expression: the smear is stepped in pieces.
      const parts = 4;
      const piece = d / 2 / parts;
      const sideA = Array.from({ length: parts }, (_, i) => `[sa${i}]trim=${(CLIP_S - d / 2 + i * piece).toFixed(3)}:${(CLIP_S - d / 2 + (i + 1) * piece).toFixed(3)},setpts=PTS-STARTPTS,gblur=sigma=${(3 * (i + 1)).toFixed(1)}[a${i}]`);
      const sideB = Array.from({ length: parts }, (_, i) => `[sb${i}]trim=${(i * piece).toFixed(3)}:${((i + 1) * piece).toFixed(3)},setpts=PTS-STARTPTS,gblur=sigma=${(3 * (parts - i)).toFixed(1)}[b${i}]`);
      const labels = (p: string) => Array.from({ length: parts }, (_, i) => `[${p}${i}]`).join('');
      const graph = [
        `[0:v]split=${parts + 1}[sa]${labels('sa')}`,
        `[1:v]split=${parts + 1}[sb]${labels('sb')}`,
        `[sa]trim=0:${st},setpts=PTS-STARTPTS[a]`,
        ...sideA,
        ...sideB,
        `[sb]trim=${h},setpts=PTS-STARTPTS[b]`,
        `[a]${labels('a')}${labels('b')}[b]concat=n=${2 * parts + 2}:v=1:a=0`,
      ].join(';');
      await ffmpeg(['-i', a, '-i', b, '-filter_complex', graph, ...ENC, '-y', out]);
    } else {
      const outA = `eq=brightness='0.4*max(0\\,(t-${st})/${h})':eval=frame`;
      const inB = `eq=brightness='0.4*max(0\\,1-t/${h})':eval=frame`;
      await ffmpeg(['-i', a, '-i', b, '-filter_complex', `[0:v]${outA}[a];[1:v]${inB}[b];[a][b]concat=n=2:v=1:a=0`, ...ENC, '-y', out]);
    }
    return { from: CLIP_S - d / 2, to: CLIP_S + d / 2 };
  }
  const offset = CLIP_S - d;
  await ffmpeg(['-i', a, '-i', b, '-filter_complex', `[0:v][1:v]xfade=transition=${kind}:duration=${d}:offset=${offset.toFixed(3)},format=yuv420p`, ...ENC, '-y', out]);
  return { from: offset, to: CLIP_S };
}

/** The cuts the cutter reports, before transitions were read (old) and now (new), and the kind at each new cut. */
async function detect(file: string) {
  const dur = await probeDuration(file);
  const raw = await cutTimes(file);
  const track = await transitionTrack(file);
  const old = shotsFromCuts(raw, dur).slice(1).map((s) => s.startS);
  const kept = raw.filter((t) => !flashInShot(track, t));
  const withRamps = [...kept, ...gradualCuts(track, kept)].sort((x, y) => x - y);
  const cuts = shotsFromCuts([...withRamps, ...mixCuts(track, withRamps)].sort((x, y) => x - y), dur).slice(1).map((s) => s.startS);
  return { old, cuts, kinds: describeCuts(track, cuts).map((c) => c.kind) };
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '-');

async function main() {
  const { pairs, out, rawNegatives, files } = args();
  const refs = await referenceFiles(files);
  if (!refs.length) throw new Error('No reference videos: pass some, or set DATABASE_URL.');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bench-transitions-'));
  try {
    const clips = await stretches(refs, CLIP_S, dir, 'clip');
    const negatives = (await stretches(refs, 3, dir, 'neg')).slice(0, 12);
    // Pairs from different shots, spread over the list (neighbours often share a set).
    const step = Math.max(1, Math.floor(clips.length / 2));
    const pairList = Array.from({ length: Math.min(pairs, Math.floor(clips.length / 2)) }, (_, i) => [clips[i], clips[(i + step) % clips.length]] as const);
    console.log(`${refs.length} reference(s), ${clips.length} stretches, ${pairList.length} pair(s), ${negatives.length} negative(s)\n`);

    const rows: { family: string; kind: string; d: number; oldFound: boolean; newFound: boolean; oldCuts: number; newCuts: number; newIn: number; oldIn: number; newKind: string | null }[] = [];
    let n = 0;
    const errors: string[] = [];
    for (const [family, kinds] of Object.entries(FAMILIES)) {
      for (const kind of kinds) {
        for (const d of kind === 'hardcut' ? [0] : DURATIONS) {
          for (const [a, b] of pairList) {
            const f = path.join(dir, `s${n++}.mp4`);
            let span: { from: number; to: number };
            let r: Awaited<ReturnType<typeof detect>>;
            try {
              span = await join(a, b, kind, d || 0.3, f);
              r = await detect(f);
            } catch (err) {
              errors.push(`${kind} ${d}s: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
              continue;
            }
            const inside = (t: number) => t >= span.from - 0.2 && t <= span.to + 0.2;
            const hit = r.cuts.findIndex(inside);
            rows.push({
              family,
              kind,
              d,
              oldFound: r.old.length === 1 && inside(r.old[0]),
              newFound: r.cuts.length === 1 && inside(r.cuts[0]),
              oldCuts: r.old.length,
              newIn: r.cuts.filter(inside).length,
              oldIn: r.old.filter(inside).length,
              newCuts: r.cuts.length,
              newKind: hit >= 0 ? r.kinds[hit] : null,
            });
          }
        }
      }
      const fam = rows.filter((r) => r.family === family);
      const byD = (d: number) => fam.filter((r) => r.d === d);
      const ds = family === 'cut' ? [0] : DURATIONS;
      console.log(
        `${family.padEnd(6)} old ${pct(fam.filter((r) => r.oldFound).length, fam.length).padStart(4)} → new ${pct(fam.filter((r) => r.newFound).length, fam.length).padStart(4)}   ` +
          ds.map((d) => `${d ? d.toFixed(1) + 's' : 'cut '} ${pct(byD(d).filter((r) => r.oldFound).length, byD(d).length)}→${pct(byD(d).filter((r) => r.newFound).length, byD(d).length)}`).join('  ') +
          `   new misses: none ${fam.filter((r) => r.newIn === 0).length}, split ${fam.filter((r) => r.newIn > 1).length}, extra ${fam.filter((r) => r.newIn === 1 && r.newCuts > 1).length}` +
          `   kinds: ${[...new Set(fam.map((r) => r.newKind ?? 'missed'))].join(', ')}`,
      );
    }
    const misses = rows.filter((r) => !r.newFound);
    const worst = Object.entries(
      misses.reduce<Record<string, number>>((m, r) => ((m[r.kind] = (m[r.kind] ?? 0) + 1), m), {}),
    ).sort((x, y) => y[1] - x[1]);
    console.log(`\nall    old ${pct(rows.filter((r) => r.oldFound).length, rows.length)} → new ${pct(rows.filter((r) => r.newFound).length, rows.length)} of ${rows.length} samples`);
    console.log(`missed or split most: ${worst.slice(0, 10).map(([k, c]) => `${k} ${c}`).join(', ') || 'none'}`);
    const extraNew = rows.filter((r) => r.newCuts > 1).length;
    const extraOld = rows.filter((r) => r.oldCuts > 1).length;
    console.log(`samples with more than one cut: old ${extraOld}, new ${extraNew}`);

    if (errors.length) console.log(`skipped (ffmpeg could not make the sample): ${errors.length} — ${[...new Set(errors.map((e) => e.split(' ')[0]))].join(', ')}`);
    const neg = [];
    for (const f of negatives) neg.push(await detect(f));
    // Vendor clips: one take each (8 s of Veo / Grok), with pans, zooms and push-ins — no cut anywhere.
    if (rawNegatives > 0) {
      const { db } = await import('../lib/db');
      const { segments } = await import('../lib/db/schema');
      const { localPath } = await import('../lib/storage');
      const { existsSync } = await import('node:fs');
      const rows = await db.selectDistinct({ url: segments.rawVideoUrl }).from(segments).where(isNotNull(segments.rawVideoUrl)).limit(rawNegatives * 3);
      const raws = rows.map((x) => (x.url ? localPath(x.url) : null)).filter((f): f is string => Boolean(f && existsSync(f))).slice(0, rawNegatives);
      const rawRes = [];
      for (const f of raws) rawRes.push({ file: f, ...(await detect(f).catch(() => ({ old: [], cuts: [], kinds: [] }))) });
      const bad = rawRes.filter((x) => x.cuts.length > x.old.length);
      console.log(`vendor clips: false cuts old ${rawRes.reduce((s, x) => s + x.old.length, 0)}, new ${rawRes.reduce((s, x) => s + x.cuts.length, 0)} over ${rawRes.length} single takes${bad.length ? ` — new ones in: ${bad.map((x) => `${path.basename(x.file)} @${x.cuts.filter((c) => !x.old.includes(c)).join(',')}`).join('; ')}` : ''}`);
    }
    console.log(`negatives: false cuts old ${neg.reduce((s, r) => s + r.old.length, 0)}, new ${neg.reduce((s, r) => s + r.cuts.length, 0)} over ${neg.length} stretches of 3 s`);
    if (out) await writeFile(out, JSON.stringify({ refs, rows, negatives: neg }, null, 1));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
