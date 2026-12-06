import { NextResponse } from 'next/server';
import { listGuide } from '@/lib/guide';

/** The Guide's articles in order: { articles: [{ slug, title, summary }] }. Anyone signed in. */
export async function GET() {
  return NextResponse.json({ articles: await listGuide() });
}
