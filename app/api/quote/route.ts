import { NextResponse } from 'next/server';
import { quoteRun } from '@/lib/domain/quote';
import { PACES, type Pace } from '@/lib/domain/segmenter';
import { normalizeImageChoice, normalizeVideoChoice } from '@/lib/providers/catalog';
import { viaClaudeCode } from '@/lib/claudeCode/structured';

/**
 * Server-authoritative estimate. The client never computes a price — if it
 * did, the price would be editable, and the whole "no generation starts until
 * you confirm this estimate" guarantee would be theatre.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const script = typeof body?.script === 'string' ? body.script : '';
  const speed = Number(body?.speed);
  const voiceId = body?.voiceId ? String(body.voiceId) : undefined;
  const pace = PACES.some((p) => p.id === body?.pace) ? (body.pace as Pace) : 'calm';

  if (!script.trim()) {
    return NextResponse.json({ error: 'script is required' }, { status: 400 });
  }
  if (!Number.isFinite(speed) || speed <= 0 || speed > 3) {
    return NextResponse.json({ error: 'speed must be between 0 and 3' }, { status: 400 });
  }

  // The models picked in the wizard (none = the defaults): the quote prices those; the planner
  // costs nothing when it runs on the Claude plan.
  const choice = (v: unknown) => (typeof v === 'string' && v && v !== 'default' ? v : null);
  const models = {
    imageProvider: normalizeImageChoice(choice(body?.imageProvider)),
    videoProvider: normalizeVideoChoice(choice(body?.videoProvider)),
    claudePlan: await viaClaudeCode().catch(() => false),
  };
  return NextResponse.json(quoteRun({ script, speed, voiceId, pace, models }));
}
