import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { fileVideos, getFolder } from '@/lib/library/folders';
import { requestViewer } from '@/lib/api/guard';
import { visibleRunIds } from '@/lib/channels/access';

/** File videos in a folder: { ids: string[], folderId: string | null } (null takes them out of any folder). */
export async function POST(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const ids: string[] = Array.isArray(body?.ids) ? body.ids.map(String).slice(0, 500) : [];
  if (!ids.length) return NextResponse.json({ error: 'Pick a video first.' }, { status: 400 });
  const folderId = body?.folderId ? String(body.folderId) : null;
  const folder = folderId ? await getFolder(brand.id, folderId) : null;
  if (folderId && !folder) return NextResponse.json({ error: 'That folder is gone — reload the page.' }, { status: 404 });
  const moved = await fileVideos(brand.id, await visibleRunIds(await requestViewer(), ids), folder?.id ?? null);
  return NextResponse.json({ ok: true, moved, folder: folder ? { id: folder.id, name: folder.name } : null });
}
