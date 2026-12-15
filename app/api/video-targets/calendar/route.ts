import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { currentUser } from '@/lib/auth/server';
import { viewerOf } from '@/lib/channels/access';
import { calendarChannels, calendarItems } from '@/lib/channels/targets';

const MAX_DAYS = 62;

/**
 * The posting calendar (/channels/calendar): our channels' tags planned in a
 * range, and the ones still to post with no time yet.
 *
 *   GET ?from=ISO&to=ISO[&channelId=…][&mine=1]
 *       → { channels, items, unscheduled }
 *
 * The owner sees every channel of ours; a member only the ones they manage.
 * `mine=1` keeps the channels this person manages; `channelId` one channel.
 * The range is at most 62 days.
 */
export async function GET(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ channels: [], items: [], unscheduled: [] });
  const sp = new URL(req.url).searchParams;
  const from = new Date(sp.get('from') ?? '');
  const to = new Date(sp.get('to') ?? '');
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from)
    return NextResponse.json({ error: 'Give from and to: ISO date-times, from before to.' }, { status: 400 });
  if (to.getTime() - from.getTime() > MAX_DAYS * 86_400_000) return NextResponse.json({ error: `At most ${MAX_DAYS} days at once.` }, { status: 400 });
  const viewer = viewerOf(await currentUser());
  const channels = await calendarChannels(brand.id, viewer);
  let shown = channels;
  if (sp.get('mine') === '1') shown = shown.filter((c) => c.managed);
  const one = sp.get('channelId');
  if (one) shown = shown.filter((c) => c.id === one);
  const { items, unscheduled } = await calendarItems(
    shown.map((c) => c.id),
    from,
    to,
  );
  return NextResponse.json({ channels, items, unscheduled });
}
