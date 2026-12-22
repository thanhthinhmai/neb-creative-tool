import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { getSetting } from '@/lib/settings/general';
import { AUTO_FIX_DEFAULTS, STANDARD, readAutoFixSettings, saveAutoFixSettings } from '@/lib/settings/autoFix';

/**
 * Settings › QC & auto-fix (lib/settings/autoFix.ts).
 *   GET                 the settings in force, the defaults, the Standard (the values locked while
 *                       settings.standard is on) and the main video model (a fallback equal to it does nothing)
 *   POST { …fields }    change them — owner, signed-in browser only: turning it on lets the worker spend.
 *                       A Standard field with another value is refused while the Standard is on.
 */
const extras = () => ({ defaults: AUTO_FIX_DEFAULTS, standard: STANDARD, mainVideo: getSetting('VIDEO_PROVIDER') });

export async function GET() {
  return NextResponse.json({ settings: readAutoFixSettings(), ...extras() });
}

export async function POST(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  try {
    return NextResponse.json({ settings: saveAutoFixSettings(body ?? {}), ...extras() });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
