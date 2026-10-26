import { NextResponse } from 'next/server';
import { notFound, conversationInBrand } from '@/lib/api/guard';
import { stopTurn } from '@/lib/flo/running';

/** Stop the conversation's running turn: POST { conversationId }. */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const id = String(body?.conversationId ?? '');
  if (!id) return NextResponse.json({ error: 'conversationId is required' }, { status: 400 });
  if (!(await conversationInBrand(id))) return notFound('Conversation not found.');
  return NextResponse.json({ stopped: stopTurn(id) });
}
