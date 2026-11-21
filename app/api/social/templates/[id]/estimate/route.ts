import { NextResponse } from 'next/server';
import { estimateTemplate } from '@/lib/social/build';
import { notFound, templateInBrand } from '@/lib/api/guard';

/**
 * What a video from this template will cost — the estimate its run holds.
 * ?image=&video= are the models picked in the creator (none = the defaults).
 * Nothing generates here.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const t = await templateInBrand(id);
  if (!t) return notFound('not found');
  const q = new URL(req.url).searchParams;
  return NextResponse.json({ estimate: estimateTemplate(t, { imageProvider: q.get('image'), videoProvider: q.get('video') }) });
}
