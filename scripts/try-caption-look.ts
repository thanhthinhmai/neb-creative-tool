/**
 * Measure a reference's spoken captions (lib/social/captionLook.ts) and draw ours
 * in that style next to the original, for an eye check:
 *   npx tsx --env-file=.env.local scripts/try-caption-look.ts <projectId…> [--out dir]
 * Writes <out>/<id>-compare.jpg: left the reference, right the same frames with
 * our captions (its own transcript, our renderer) on the reference with its
 * caption band blurred.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { db } from '../lib/db';
import { socialProjects } from '../lib/db/schema';
import { localPath } from '../lib/storage';
import { captionStyleFromLook, measureCaptionLook } from '../lib/social/captionLook';
import { buildAss } from '../lib/render/captions';
import { run as ffmpeg } from '../lib/render/ffmpeg';

async function main() {
  const args = process.argv.slice(2);
  const oi = args.indexOf('--out');
  const out = oi >= 0 ? args[oi + 1] : 'docs/caption-look';
  const ids = args.filter((a, i) => !a.startsWith('--') && i !== oi + 1);
  await mkdir(out, { recursive: true });
  for (const id of ids) {
    const [p] = await db.select().from(socialProjects).where(sql`${socialProjects.id}::text like ${id + '%'}`);
    const words = (p?.referenceTranscript as { words?: { word: string; start: number; end: number }[] } | null)?.words ?? [];
    const video = p?.referenceVideoUrl ? localPath(p.referenceVideoUrl) : null;
    if (!p || !video) { console.log(`${id}: no project / video`); continue; }
    const t0 = Date.now();
    const look = await measureCaptionLook(video, words, (l) => console.log(`  ${l}`));
    console.log(`${id} ${p.name.slice(0, 50)}: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (!look) continue;
    const style = captionStyleFromLook(look);
    console.log('  style', JSON.stringify(style));
    // Our captions over the reference (720 wide), the reference's band blurred out.
    const W = 720, H = 1280;
    const ass = buildAss({ style, words, width: W, height: H });
    const assFile = path.join(out, `${id}.ass`);
    await writeFile(assFile, ass);
    const y0 = Math.max(0, look.y - look.height * 2.2), bh = look.height * 4.4;
    const times = [0.25, 0.4, 0.55, 0.7].map((f) => +(f * (words[words.length - 1]?.end ?? 10)).toFixed(2));
    const tiles: string[] = [];
    for (const [i, t] of times.entries()) {
      const a = path.join(out, `${id}-${i}a.jpg`), b = path.join(out, `${id}-${i}b.jpg`);
      await ffmpeg(['-ss', String(t), '-i', video, '-frames:v', '1', '-vf', `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2`, a]);
      await ffmpeg(['-ss', String(t), '-i', video, '-frames:v', '1', '-vf',
        `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,split[x][y];[y]crop=iw:ih*${bh.toFixed(3)}:0:ih*${y0.toFixed(3)},boxblur=20[z];[x][z]overlay=0:H*${y0.toFixed(3)},setpts=PTS+${t}/TB,subtitles=${path.basename(assFile)}`, path.resolve(b)], { cwd: out });
      tiles.push(a, b);
    }
    const inputs = tiles.flatMap((t) => ['-i', t]);
    await ffmpeg([...inputs, '-filter_complex', `${tiles.map((_, i) => `[${i}]scale=360:640[s${i}]`).join(';')};${tiles.map((_, i) => `[s${i}]`).join('')}xstack=inputs=${tiles.length}:layout=${tiles.map((_, i) => `${(i % 4) * 360}_${Math.floor(i / 4) * 640}`).join('|')}`, path.join(out, `${id}-compare.jpg`)]);
    console.log(`  → ${path.join(out, `${id}-compare.jpg`)}`);
  }
}
main().then(() => process.exit(0));
