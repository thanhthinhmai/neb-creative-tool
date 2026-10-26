import { NextResponse } from 'next/server';
import { readEvents } from '@/lib/accounts/events';

/**
 * What happened to the accounts (lib/accounts/events.ts), newest first.
 *   GET ?account=<id>&limit=<n>&since=<ms>
 * Ids, kinds and sentences only: no key, token or proxy password is ever logged.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const limit = Number(q.get('limit') ?? 50);
  const since = Number(q.get('since') ?? 0);
  return NextResponse.json({
    events: readEvents({ account: q.get('account'), limit: Number.isFinite(limit) ? limit : 50, since: Number.isFinite(since) && since > 0 ? since : null }),
  });
}
