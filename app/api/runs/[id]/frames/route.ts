import { NextResponse } from 'next/server';
import { asc, eq } from 'drizzle-orm';
import path from 'node:path';
import { db } from '@/lib/db';
import { segments } from '@/lib/db/schema';
import { notFound, runInBrand } from '@/lib/api/guard';
import { contentDisposition, fileName, localBytes } from '@/lib/library/download';
import { zip } from '@/lib/static/zip';

/** The image's real type from its first bytes: a stored ".png" is sometimes WebP or JPEG. */
function imageType(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/**
 * The run's frames as one ZIP (customer feedback 2026-12-01: "let us download the
 * image library"): every shot's start frame and end frame, "01-start.png",
 * "01-end.png"… in shot order. ?all=1 adds each frame's earlier drawings (its
 * redraw history) under history/. Mock frames and frames on another host are left out.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  const all = new URL(req.url).searchParams.get('all') === '1';
  const rows = await db.select().from(segments).where(eq(segments.runId, id)).orderBy(asc(segments.index));

  const files: { name: string; data: Buffer }[] = [];
  const seen = new Set<string>();
  const add = async (url: string | null | undefined, name: string) => {
    if (!url || seen.has(url)) return;
    const data = await localBytes(url);
    if (!data) return;
    seen.add(url);
    const ext = imageType(data) ?? (path.extname(url.split('?')[0]).slice(1).toLowerCase() || 'png');
    files.push({ name: `${name}.${ext}`, data });
  };
  for (const s of rows) {
    const n = String(s.index + 1).padStart(2, '0');
    await add(s.frameUrl, `${n}-start`);
    await add(s.endFrameUrl, `${n}-end`);
  }
  if (all) {
    for (const s of rows) {
      const n = String(s.index + 1).padStart(2, '0');
      // Oldest first, numbered: history/01-start-v1.png is the shot's first drawing.
      const history = [...(s.frameHistory ?? [])].sort((a, b) => a.at.localeCompare(b.at));
      for (const [i, v] of history.entries()) {
        await add(v.frameUrl, `history/${n}-start-v${i + 1}`);
        await add(v.endFrameUrl, `history/${n}-end-v${i + 1}`);
      }
    }
  }
  if (!files.length) return NextResponse.json({ error: 'This run has no frames to download yet.' }, { status: 404 });

  const archive = zip(files);
  return new NextResponse(new Uint8Array(archive), {
    headers: {
      'content-type': 'application/zip',
      'content-length': String(archive.length),
      // The run's name cut short first, so " frames" / " frames (all)" survive fileName's 120-character cut.
      'content-disposition': contentDisposition(fileName(`${run.name.slice(0, 90).trim()} - frames${all ? ' (all)' : ''}`, 'zip')),
      'cache-control': 'no-store',
    },
  });
}
