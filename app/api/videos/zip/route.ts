import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { getVideos } from '@/lib/library/videos';
import { currentUser } from '@/lib/auth/server';
import { viewerOf } from '@/lib/channels/access';
import { fileName, localBytes } from '@/lib/library/download';
import { zip } from '@/lib/static/zip';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { exportVersions } from '@/lib/db/schema';

/**
 * A ZIP of the selected videos' exports: POST { ids, includeOutdated?, ratios? }.
 * ratios: true also puts in each video's latest export in its other formats
 * (4:5, 1:1, 16:9 — export_versions), named "Name · 4x5.mp4".
 * Videos never exported are left out; outdated exports are left out too unless
 * asked for (the answer header says which were skipped). Names keep each
 * video's own name; two with the same name are numbered.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const ids = (Array.isArray(body?.ids) ? body.ids : []).filter((v: unknown): v is string => typeof v === 'string').slice(0, 50);
  if (!ids.length) return NextResponse.json({ error: 'Pick the videos to download.' }, { status: 400 });
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'not found' }, { status: 404 });
  // A member zips only what their library shows them (lib/channels/access.ts).
  const videos = await getVideos(brand.id, ids, viewerOf(await currentUser()));
  const files: { name: string; data: Buffer }[] = [];
  const skipped: string[] = [];
  const used = new Map<string, number>();
  for (const v of videos) {
    if (!v.exportUrl || (v.outdated && !body.includeOutdated)) {
      skipped.push(v.name);
      continue;
    }
    const data = await localBytes(v.exportUrl);
    if (!data) {
      skipped.push(v.name);
      continue;
    }
    let name = fileName(v.name, 'mp4');
    const n = (used.get(name) ?? 0) + 1;
    used.set(name, n);
    if (n > 1) name = name.replace(/\.mp4$/, ` (${n}).mp4`);
    files.push({ name, data });
  }
  if (body.ratios === true && videos.length) {
    const other = await db
      .select()
      .from(exportVersions)
      .where(and(inArray(exportVersions.runId, videos.map((v) => v.id)), eq(exportVersions.native, false)))
      .orderBy(desc(exportVersions.createdAt));
    const seen = new Set<string>();
    for (const e of other) {
      const key = `${e.runId}|${e.aspectRatio}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const data = await localBytes(e.url);
      const v = videos.find((x) => x.id === e.runId);
      if (!data || !v) continue;
      let name = fileName(`${v.name} · ${e.aspectRatio.replace(':', 'x')}`, 'mp4');
      const n = (used.get(name) ?? 0) + 1;
      used.set(name, n);
      if (n > 1) name = name.replace(/\.mp4$/, ` (${n}).mp4`);
      files.push({ name, data });
    }
  }
  if (!files.length) {
    return NextResponse.json({ error: 'None of these has an up-to-date export. Export them from the editor first.', skipped }, { status: 409 });
  }
  const archive = zip(files);
  const date = new Date().toISOString().slice(0, 10);
  return new NextResponse(new Uint8Array(archive), {
    headers: {
      'content-type': 'application/zip',
      'content-length': String(archive.length),
      'content-disposition': `attachment; filename="videos-${date}.zip"`,
      'x-skipped': encodeURIComponent(JSON.stringify(skipped)),
      'cache-control': 'no-store',
    },
  });
}
