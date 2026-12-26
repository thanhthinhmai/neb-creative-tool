import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { measureProjectCaptions } from './captionLook';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { socialProjects } from '../db/schema';
import { localPath, save } from '../storage';
import { run as ffmpeg } from '../render/ffmpeg';
import { analyzeReference, planClone } from './analyze';
import { detectShots, settledStills, type DetectedShot } from './video';
import { downloadReference } from './download';
import { measureOnScreenText } from './onScreenText';
import type { ReferenceAnalysis, SocialPhoto } from './schema';
import { prepareVoice } from '../voice/project';

/**
 * The Social project lifecycle outside the request: analysis and re-planning
 * take minutes (Claude reading 20-odd images, twice), so the API starts them
 * and returns, and the page polls the project's status.
 *
 *   downloading -> analyzing  fetch the reference from its link (yt-dlp)
 *   analyzing -> ready        detect shots, analyse them, plan the clone
 *   planning  -> ready        re-plan after photos were added
 *   * -> failed (error set)   anything that throws
 */

const MAX_EDGE = 1280;

/** A product photo as stored: long edge capped, transparency flattened onto white. */
export async function saveProductPhoto(data: Buffer, name: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-photo-'));
  try {
    const src = path.join(dir, 'in');
    const out = path.join(dir, 'out.jpg');
    await writeFile(src, data);
    await ffmpeg([
      '-i', src,
      '-filter_complex',
      `[0:v]scale='if(gt(iw,ih),min(${MAX_EDGE},iw),-2)':'if(gt(iw,ih),-2,min(${MAX_EDGE},ih))',` +
        'format=rgba,split[a][b];[a]drawbox=c=white:t=fill[bg];[bg][b]overlay=format=auto',
      '-q:v', '2', out,
    ]);
    const digest = createHash('sha256').update(data).digest('hex');
    return (await save({ data: await readFile(out), ext: 'jpg', key: `social-photo|${digest}|${name}` })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function fail(id: string, err: unknown) {
  await db
    .update(socialProjects)
    .set({ status: 'failed', error: err instanceof Error ? err.message : String(err), updatedAt: new Date() })
    .where(eq(socialProjects.id, id));
}

/** Plan (or re-plan) from the stored analysis and the current photos. */
async function plan(id: string) {
  const [p] = await db.select().from(socialProjects).where(eq(socialProjects.id, id));
  if (!p) throw new Error('Social project not found');
  const analysis = p.analysis as unknown as ReferenceAnalysis & { detected: DetectedShot[] };
  const photos = p.photos as SocialPhoto[];
  const result = await planClone({
    analysis,
    shots: analysis.detected,
    photos,
    productName: p.productName,
    brief: p.brief,
    facts: p.productFacts,
    aspectRatio: p.aspectRatio,
  });
  // The photo descriptions come back with the plan: keep them on the photos.
  const described = photos.map((ph, i) => {
    const d = result.photos.find((x) => x.index === i);
    return d ? { ...ph, view: d.view, description: d.description } : ph;
  });
  await db
    .update(socialProjects)
    .set({
      photos: described,
      plan: result as unknown as Record<string, unknown>,
      // 'ready' once the voice lines are written too (below).
      status: 'planning',
      error: null,
      updatedAt: new Date(),
    })
    .where(eq(socialProjects.id, id));
  // What the reference says, and our lines in its places.
  await prepareVoice(id);
  // The reference's own caption look (UGC/VSL captions), in the background: read when the editor is built.
  void measureProjectCaptions(id);
  await db.update(socialProjects).set({ status: 'ready', error: null, updatedAt: new Date() }).where(eq(socialProjects.id, id));
}

export async function analyzeProject(id: string): Promise<void> {
  try {
    let [p] = await db.select().from(socialProjects).where(eq(socialProjects.id, id));
    if (!p) throw new Error('Social project not found');
    if (!p.referenceVideoUrl && p.sourceUrl) {
      const { url, title } = await downloadReference(p.sourceUrl, p.brandId);
      [p] = await db
        .update(socialProjects)
        .set({
          referenceVideoUrl: url,
          status: 'analyzing',
          // A name typed by the user wins; otherwise the post's own title helps tell clones apart.
          ...(p.name.endsWith(' clone') && title ? { name: `${p.productName} · ${title.slice(0, 60)}` } : {}),
          updatedAt: new Date(),
        })
        .where(eq(socialProjects.id, id))
        .returning();
    }
    const file = localPath(p.referenceVideoUrl);
    if (!file) throw new Error('The reference video is not on disk.');
    const { durationS, shots: found } = await detectShots(file, p.referenceVideoUrl);
    const read = await analyzeReference(found, file);
    const shots = await settledStills(file, p.referenceVideoUrl, found, read.shots);
    // The overlay text measured by OCR: its exact line and size, and its boxes (lib/social/onScreenText.ts).
    const analysis = { ...read, shots: await measureOnScreenText(read.shots, shots, file) };
    await db
      .update(socialProjects)
      .set({
        durationS,
        analysis: { ...analysis, detected: shots } as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      })
      .where(eq(socialProjects.id, id));
    await plan(id);
  } catch (err) {
    await fail(id, err);
  }
}

export async function replanProject(id: string): Promise<void> {
  try {
    await plan(id);
  } catch (err) {
    await fail(id, err);
  }
}
