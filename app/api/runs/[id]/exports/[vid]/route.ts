import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { exportVersions } from '@/lib/db/schema';
import { isUuid, notFound, runInBrand } from '@/lib/api/guard';
import { contentDisposition, fileName, localBytes } from '@/lib/library/download';

/** Download one kept export (any format), named after the video and its format: "Name · 4x5.mp4". */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; vid: string }> }) {
  const { id, vid } = await ctx.params;
  const run = await runInBrand(id);
  if (!run || !isUuid(vid)) return notFound('not found');
  const [v] = await db
    .select({ url: exportVersions.url, aspectRatio: exportVersions.aspectRatio, native: exportVersions.native, createdAt: exportVersions.createdAt })
    .from(exportVersions)
    .where(and(eq(exportVersions.id, vid), eq(exportVersions.runId, id)));
  if (!v) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const data = await localBytes(v.url);
  if (!data) return NextResponse.json({ error: 'The file is gone from this computer.' }, { status: 410 });
  const name = fileName(`${run.name ?? 'video'}${v.native ? '' : ` · ${v.aspectRatio.replace(':', 'x')}`}`, 'mp4');
  return new NextResponse(new Uint8Array(data), {
    headers: {
      'content-type': 'video/mp4',
      'content-length': String(data.length),
      'content-disposition': contentDisposition(name),
      'cache-control': 'no-store',
    },
  });
}
