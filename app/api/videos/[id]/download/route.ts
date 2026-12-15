import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { getVideo } from '@/lib/library/videos';
import { currentUser } from '@/lib/auth/server';
import { viewerOf } from '@/lib/channels/access';
import { contentDisposition, fileName, localBytes } from '@/lib/library/download';

/**
 * Download a video's export, named after the video (Vietnamese kept).
 *   GET          the file — 409 { outdated: true } when the video changed since it
 *                was rendered: the library renders it afresh first (POST
 *                /api/editor/<id>/export) and asks again when that is done
 *   GET ?any=1   the file even when outdated
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const brand = await currentBrand();
  // A member downloads only what their library shows them (lib/channels/access.ts).
  const v = brand ? await getVideo(brand.id, id, viewerOf(await currentUser())) : null;
  if (!v) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (!v.exportUrl) return NextResponse.json({ error: 'Not exported yet.', outdated: true }, { status: 409 });
  if (v.outdated && !new URL(req.url).searchParams.has('any')) {
    return NextResponse.json({ error: 'The video changed since it was exported.', outdated: true }, { status: 409 });
  }
  const bytes = await localBytes(v.exportUrl);
  if (!bytes) return NextResponse.json({ error: 'The export file is missing — export it again from the editor.' }, { status: 410 });
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      'content-type': 'video/mp4',
      'content-length': String(bytes.length),
      'content-disposition': contentDisposition(fileName(v.name, 'mp4')),
      'cache-control': 'no-store',
    },
  });
}
