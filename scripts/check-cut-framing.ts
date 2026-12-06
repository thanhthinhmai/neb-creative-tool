/**
 * Calibration for the cut framing (lib/social/cutFraming.ts).
 *  1. Known answers: a reference frame against itself cropped 1.15×, 1.3×, 1.6× (punch-ins),
 *     the crop against the full frame (a pull-out), and frames of other videos (new).
 *  2. Every cut of the Social references in the database, with a contact sheet
 *     (frame before | frame after | the verdict) to judge by eye.
 *   npx tsx --env-file=.env.local scripts/check-cut-framing.ts [--max=40] [--out=dir]
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { desc } from 'drizzle-orm';
import sharp from 'sharp';
import { db, pool } from '../lib/db';
import { socialProjects } from '../lib/db/schema';
import { run as ffmpeg } from '../lib/render/ffmpeg';
import { cutFramingAt, fitCut, framingOf } from '../lib/social/cutFraming';
import { localPath } from '../lib/storage';

type Grey = { px: Float32Array; w: number; h: number };

async function greyOf(buf: Buffer, crop?: { s: number; fx: number; fy: number }): Promise<Grey> {
  let img = sharp(buf);
  const m = await img.metadata();
  if (crop) {
    const w = Math.round(m.width! / crop.s);
    const h = Math.round(m.height! / crop.s);
    img = sharp(buf).extract({ left: Math.round((m.width! - w) * crop.fx), top: Math.round((m.height! - h) * crop.fy), width: w, height: h });
  }
  const out = await img.resize(96, Math.round((96 * m.height!) / m.width!), { fit: 'fill' }).greyscale().blur(1).raw().toBuffer();
  return { px: Float32Array.from(out), w: 96, h: Math.round((96 * m.height!) / m.width!) };
}

async function frameAt(file: string, at: number): Promise<Buffer> {
  const out = path.join(process.env.TEMP ?? '.', `cf-${process.pid}-${Math.random().toString(36).slice(2)}.png`);
  await ffmpeg(['-ss', at.toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=360:-2', out]);
  return sharp(out).png().toBuffer();
}

async function main() {
  const args = process.argv.slice(2);
  const max = Number(args.find((a) => a.startsWith('--max='))?.slice(6) ?? 40);
  const outDir = args.find((a) => a.startsWith('--out='))?.slice(6) ?? path.join(process.env.TEMP ?? '.', 'cut-framing');
  await mkdir(outDir, { recursive: true });
  const projects = (await db.select().from(socialProjects).orderBy(desc(socialProjects.createdAt)).limit(60))
    .map((p) => ({ id: p.id, file: localPath(p.referenceVideoUrl), shots: ((p.analysis as { detected?: { startS: number; endS: number }[] } | null)?.detected ?? []) }))
    .filter((p) => p.file && p.shots.length > 1);
  const seen = new Set<string>();
  const uniq = projects.filter((p) => !seen.has(p.file!) && seen.add(p.file!));
  console.log(`${uniq.length} distinct references`);

  // 1. Known answers.
  const samples: Buffer[] = [];
  for (const p of uniq.slice(0, 6)) samples.push(await frameAt(p.file!, (p.shots[0].startS + p.shots[0].endS) / 2));
  const t0 = Date.now();
  let fits = 0;
  for (const [i, buf] of samples.entries()) {
    const A = await greyOf(buf);
    for (const c of [{ s: 1.15, fx: 0.5, fy: 0.5 }, { s: 1.3, fx: 0.3, fy: 0.4 }, { s: 1.6, fx: 0.6, fy: 0.3 }]) {
      const B = await greyOf(buf, c);
      const f = framingOf(fitCut(A, B), A.w, A.h);
      const back = framingOf(fitCut(B, A), A.w, A.h);
      fits += 2;
      console.log(`  sample ${i} crop ${c.s}: ${f.kind} ${f.zoom} (match ${f.match})  · reversed: ${back.kind} ${back.zoom} (match ${back.match})`);
    }
    const other = await greyOf(samples[(i + 1) % samples.length]);
    const n = framingOf(fitCut(A, other), A.w, A.h);
    fits++;
    console.log(`  sample ${i} vs another video: ${n.kind} (match ${n.match})`);
  }
  console.log(`  ${((Date.now() - t0) / fits).toFixed(0)} ms a fit`);

  // 2. Real cuts.
  const rows: { id: string; k: number; kind: string; zoom: number; match: number }[] = [];
  const tiles: Buffer[] = [];
  for (const p of uniq) {
    for (let k = 1; k < p.shots.length && rows.length < max; k++) {
      const prev = p.shots[k - 1];
      const next = p.shots[k];
      const f = await cutFramingAt(p.file!, next.startS, prev.startS, next.endS);
      if (!f) continue;
      rows.push({ id: p.id.slice(0, 8), k, kind: f.kind, zoom: f.zoom, match: f.match });
      const [a, b] = await Promise.all([frameAt(p.file!, Math.max(prev.startS + 0.01, next.startS - 0.08)), frameAt(p.file!, Math.min(next.endS - 0.02, next.startS + 0.06))]);
      const h = 320;
      const [ra, rb] = await Promise.all([sharp(a).resize({ height: h }).toBuffer(), sharp(b).resize({ height: h }).toBuffer()]);
      const wa = (await sharp(ra).metadata()).width!;
      const wb = (await sharp(rb).metadata()).width!;
      const label = Buffer.from(`<svg width="${wa + wb + 8}" height="40"><rect width="100%" height="100%" fill="#111"/><text x="6" y="27" font-size="20" fill="#fff" font-family="sans-serif">${p.id.slice(0, 8)} cut ${k}: ${f.kind} ${f.zoom}× · match ${f.match}</text></svg>`);
      tiles.push(await sharp({ create: { width: wa + wb + 8, height: h + 40, channels: 3, background: '#111' } })
        .composite([{ input: ra, left: 0, top: 40 }, { input: rb, left: wa + 8, top: 40 }, { input: label, left: 0, top: 0 }]).jpeg().toBuffer());
    }
  }
  for (const r of rows) console.log(`${r.id} cut ${r.k}: ${r.kind.padEnd(8)} zoom ${r.zoom} match ${r.match}`);
  const by = (k: string) => rows.filter((r) => r.kind === k).length;
  console.log(`cuts ${rows.length}: new ${by('new')} · punch-in ${by('punch-in')} · pull-out ${by('pull-out')} · jump ${by('jump')}`);
  const ms = rows.map((r) => r.match).sort((a, b) => a - b);
  console.log(`match: ${ms.map((m) => m.toFixed(2)).join(' ')}`);
  for (let i = 0; i < tiles.length; i += 8) {
    const part = tiles.slice(i, i + 8);
    const metas = await Promise.all(part.map((t) => sharp(t).metadata()));
    const W = Math.max(...metas.map((m) => m.width!));
    const H = metas.reduce((s, m) => s + m.height! + 6, 0);
    let y = 0;
    const comp = part.map((t, j) => { const c = { input: t, left: 0, top: y }; y += metas[j].height! + 6; return c; });
    await writeFile(path.join(outDir, `sheet-${i / 8}.jpg`), await sharp({ create: { width: W, height: H, channels: 3, background: '#000' } }).composite(comp).jpeg({ quality: 80 }).toBuffer());
  }
  console.log(`sheets in ${outDir}`);
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  await pool.end().catch(() => {});
  process.exit(1);
});
