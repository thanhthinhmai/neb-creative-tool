import { NextResponse } from 'next/server';
import { BROWSER_SERVICES, type BrowserService } from '@/lib/browser/chrome';
import { accountsOf } from '@/lib/browser/known';
import { accountStatus } from '@/lib/browser/status';

/** Every consumer-service account the tool can drive (each service's first account, then the ones added), with its live status. */
export async function GET() {
  const services = Object.keys(BROWSER_SERVICES) as BrowserService[];
  const keys = (await Promise.all(services.map((s) => accountsOf(s)))).flat();
  const accounts = await Promise.all(keys.map((a) => accountStatus(a)));
  return NextResponse.json({ accounts });
}
