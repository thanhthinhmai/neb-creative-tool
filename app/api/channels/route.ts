import { after, NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { channels } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import { mayChange } from '@/lib/library/creator';
import { ChannelLinkError, detectChannel, KINDS, PLATFORM_LABEL, type ChannelKind } from '@/lib/channels/platform';
import { listChannels, scanChannelNow } from '@/lib/channels/store';
import { cleanNote, readBody } from '@/lib/channels/input';

/** The brand's channels (?kind=own|competitor), each with its video count, total and median views, last scan. */
export async function GET(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ channels: [] });
  const k = new URL(req.url).searchParams.get('kind');
  const kind = KINDS.includes(k as ChannelKind) ? (k as ChannelKind) : undefined;
  const user = await currentUser();
  const list = await listChannels(brand.id, kind);
  return NextResponse.json({ channels: list.map((c) => ({ ...c, canChange: mayChange(user, c.createdBy) })) });
}

/** Add a channel: { url, kind, note? }. Its first scan starts after the answer (it can take a minute). */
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
  after(() => scanChannelNow(row.id).then(() => undefined));
  return NextResponse.json(
    { channel: { id: row.id, platform: row.platform, kind: row.kind, url: row.url, handle: row.handle, note: row.note }, scanning: true },
    { status: 201 },
  );
}
