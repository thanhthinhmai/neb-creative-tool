import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';

/**
 * For uptime monitors and the deploy script: is the app up and does the
 * database answer? Public (proxy.ts), and says nothing else.
 *   200 { ok: true }            503 { ok: false, error: 'database' }
 */
export const dynamic = 'force-dynamic';

export async function GET() {
  const t0 = Date.now();
  const up = await Promise.race([
    db.execute(sql`select 1`).then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 5000)),
  ]).catch(() => false);
  return NextResponse.json(up ? { ok: true, ms: Date.now() - t0 } : { ok: false, error: 'database' }, { status: up ? 200 : 503, headers: { 'cache-control': 'no-store' } });
}
