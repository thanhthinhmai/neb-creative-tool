import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { AUTO_FIX_DEFAULTS, readAutoFixSettings, saveAutoFixSettings } from '@/lib/settings/autoFix';

/**
 * Settings › QC & auto-fix (lib/settings/autoFix.ts).
 *   GET                 the settings in force and the defaults (an agent may read them)
 *   POST { …fields }    change them — owner, signed-in browser only: turning it on lets the worker spend
 */
export async function GET() {
  return NextResponse.json({ settings: readAutoFixSettings(), defaults: AUTO_FIX_DEFAULTS });
}

export async function POST(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  try {
    return NextResponse.json({ settings: saveAutoFixSettings(body ?? {}), defaults: AUTO_FIX_DEFAULTS });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
