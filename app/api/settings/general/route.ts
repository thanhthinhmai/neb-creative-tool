import { NextResponse } from 'next/server';
import { generalSettings, setSetting, type GeneralSetting } from '@/lib/settings/general';

/**
 * Settings › General (lib/settings/general.ts).
 *   GET                      each choice, its value now and where it comes from (here / .env.local / a script / default)
 *   POST { name, value }     choose a value here; value null goes back to .env.local
 */
export async function GET() {
  return NextResponse.json({ settings: generalSettings() });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  try {
    setSetting(String(body?.name) as GeneralSetting, body?.value === null ? null : String(body?.value ?? ''));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
  return NextResponse.json({ settings: generalSettings() });
}
