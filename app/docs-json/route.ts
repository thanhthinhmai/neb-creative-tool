import { NextResponse } from 'next/server';
import { buildSpec } from '@/lib/openapi/spec';

/** The OpenAPI document shown by /docs (signed-in users, like the rest of the app). */
export async function GET() {
  return NextResponse.json(await buildSpec(), { headers: { 'cache-control': 'no-store' } });
}
