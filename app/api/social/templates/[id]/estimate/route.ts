import { NextResponse } from 'next/server';
import { estimateTemplate } from '@/lib/social/build';
import { notFound, templateInBrand } from '@/lib/api/guard';

/** What a video from this template will cost — the estimate its run holds. Nothing generates here. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const t = await templateInBrand(id);
  if (!t) return notFound('not found');
  return NextResponse.json({ estimate: estimateTemplate(t) });
}
