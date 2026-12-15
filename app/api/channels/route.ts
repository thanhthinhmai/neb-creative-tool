import { after, NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { channelManagers, channels } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import { mayChange } from '@/lib/library/creator';
import { ChannelLinkError, detectChannel, KINDS, PLATFORM_LABEL, type ChannelKind } from '@/lib/channels/platform';
import { listChannels, scanChannelNow } from '@/lib/channels/store';
import { cleanNote, readBody } from '@/lib/channels/input';
import { managedOf, managersOf, viewerOf } from '@/lib/channels/access';
import { channelVisible } from '@/lib/channels/rules';
import { ownChannelChoices } from '@/lib/channels/targets';

/**
 * The brand's channels (?kind=own|competitor), each with its video count, total and median views, last scan
 * and managers. A member gets every competitor and the channels of ours they manage.
 * ?for=tag: every one of OUR channels, short (id, platform, handle, name, url, managed), the ones the person
 * manages first: what the Channels pickers list (anyone may tag a video with any of our channels).
 */
export async function GET(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ channels: [] });
  const sp = new URL(req.url).searchParams;
  const user = await currentUser();
  const viewer = viewerOf(user);
  if (sp.get('for') === 'tag') return NextResponse.json({ channels: await ownChannelChoices(brand.id, viewer) });
  const k = sp.get('kind');
  const kind = KINDS.includes(k as ChannelKind) ? (k as ChannelKind) : undefined;
  const managed = await managedOf(viewer);
  const list = (await listChannels(brand.id, kind)).filter((c) => channelVisible(viewer, c, managed));
  const managers = await managersOf(list.map((c) => c.id));
  return NextResponse.json({
    channels: list.map((c) => ({ ...c, canChange: mayChange(user, c.createdBy), managers: managers.get(c.id) ?? [], managed: managed.includes(c.id) })),
  });
}

/**
 * Add a channel: { url, kind, note? }. Its first scan starts after the answer (it can take a minute).
 * A member who adds one of our channels becomes its manager (else they could not see it).
 */
export async function POST(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand yet.' }, { status: 400 });
  const body = await readBody(req);
  const kind = body.kind as ChannelKind;
  if (!KINDS.includes(kind)) return NextResponse.json({ error: 'kind must be "own" or "competitor".' }, { status: 400 });
  let link;
  try {
    link = detectChannel(String(body.url ?? ''));
  } catch (err) {
    if (err instanceof ChannelLinkError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
  const [had] = await db
    .select({ kind: channels.kind })
    .from(channels)
    .where(and(eq(channels.brandId, brand.id), eq(channels.url, link.url)));
  const already = (k: string) => `This ${PLATFORM_LABEL[link.platform]} channel is already in ${k === 'own' ? 'Our channels' : 'Competitors'}.`;
  if (had) return NextResponse.json({ error: already(had.kind) }, { status: 409 });
  const user = await currentUser();
  const [row] = await db
    .insert(channels)
    .values({ brandId: brand.id, platform: link.platform, kind, url: link.url, handle: link.handle, note: cleanNote(body.note), createdBy: user?.id ?? null })
    .onConflictDoNothing()
    .returning();
  // Two adds of the same link at once: the second finds the unique index.
  if (!row) return NextResponse.json({ error: already(kind) }, { status: 409 });
  if (kind === 'own' && user?.role === 'member') await db.insert(channelManagers).values({ channelId: row.id, userId: user.id }).onConflictDoNothing();
  after(() => scanChannelNow(row.id).then(() => undefined));
  return NextResponse.json(
    { channel: { id: row.id, platform: row.platform, kind: row.kind, url: row.url, handle: row.handle, note: row.note }, scanning: true },
    { status: 201 },
  );
}
