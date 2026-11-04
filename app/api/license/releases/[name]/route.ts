import { releaseFileHandler } from '@/lib/license/http';

/** GET — one file of the newest desktop release (installer or latest*.yml), for a licensed computer (header X-CT-Lease). */
export async function GET(req: Request, ctx: { params: Promise<{ name: string }> }) {
  const { name } = await ctx.params;
  return releaseFileHandler(req, decodeURIComponent(name));
}
