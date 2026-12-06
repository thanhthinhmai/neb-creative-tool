import { NextResponse } from 'next/server';
import { readGuide } from '@/lib/guide';

/** One Guide article: { slug, title, summary, markdown }. 404 for a name that is not an article. */
export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const a = await readGuide(slug);
  if (!a) return NextResponse.json({ error: 'This guide article does not exist.' }, { status: 404 });
  return NextResponse.json(a);
}
