import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { SERVABLE } from '@/lib/desktop/releases';
import { releasesDir } from '@/lib/paths';

/**
 * One file of the releases folder: an installer to download (the /desktop page),
 * or latest.yml and the installer for the Windows app's auto-updater, which
 * sends the signed-in user's session cookie. Any signed-in user.
 */
export const dynamic = 'force-dynamic';

async function serve(name: string, head: boolean): Promise<Response> {
  if (!SERVABLE.test(name)) return new Response('Not found', { status: 404 });
  const file = path.join(releasesDir(), name);
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return new Response('Not found', { status: 404 });
  const yml = name.endsWith('.yml');
  const headers = {
    'content-type': yml ? 'text/yaml; charset=utf-8' : 'application/octet-stream',
    'content-length': String(st.size),
    'cache-control': 'no-store',
    ...(yml ? {} : { 'content-disposition': `attachment; filename="${name}"` }),
  };
  if (head) return new Response(null, { headers });
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { headers });
}

export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  return serve((await ctx.params).file, false);
}

export async function HEAD(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  return serve((await ctx.params).file, true);
}
