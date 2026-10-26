import { NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import { localPath } from '@/lib/storage';
import { ownAd } from '@/lib/static/own';
import { zip } from '@/lib/static/zip';
import { toJpeg } from '@/lib/static/jpg';

/** Every exported size of one or more ads (?ids=a,b,c) as one ZIP; &format=jpg for JPEGs. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const ids = (q.get('ids') ?? '').split(',').filter(Boolean).slice(0, 50);
  const jpg = q.get('format') === 'jpg';
  const files: { name: string; data: Buffer }[] = [];
  // Letters of any language kept ("Áo-thun"); the ZIP marks names as UTF-8 (lib/static/zip.ts).
  const slug = (s: string) => s.normalize('NFC').replace(/[^\p{L}\p{N}\- ]+/gu, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'ad';
  for (const id of ids) {
    const ad = await ownAd(id);
    if (!ad) continue;
    for (const [size, url] of Object.entries(ad.exports ?? {})) {
      const file = localPath(url);
      if (!file) continue;
      const data = await readFile(file).catch(() => null);
      if (data) files.push({ name: `${slug(ad.name)}/${slug(ad.name)}-${ad.id.slice(0, 8)}-${size.replace(/[:.]/g, 'x')}.${jpg ? 'jpg' : 'png'}`, data: jpg ? await toJpeg(data) : data });
    }
  }
  if (!files.length) return NextResponse.json({ error: 'Nothing exported to download yet.' }, { status: 404 });
  return new NextResponse(new Uint8Array(zip(files)), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="static-ads-${new Date().toISOString().slice(0, 10)}.zip"`,
    },
  });
}
