import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { folders } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import { viewerOf } from '@/lib/channels/access';
import { cleanFolderName, listFolders, nameTaken, unfiledCount } from '@/lib/library/folders';

/** The brand's library folders, with how many videos each holds, and how many are in none. */
export async function GET() {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ folders: [], unfiled: 0 });
  // Counts of the videos this person's library shows (a member: theirs and their channels').
  const viewer = viewerOf(await currentUser());
  const [list, unfiled] = await Promise.all([listFolders(brand.id, viewer), unfiledCount(brand.id, viewer)]);
  return NextResponse.json({ folders: list, unfiled });
}

/** Make a folder: { name }. Names are unique per brand (any case). */
export async function POST(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand yet.' }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  const name = cleanFolderName(body?.name);
  if (!name) return NextResponse.json({ error: 'Give the folder a name.' }, { status: 400 });
  if (await nameTaken(brand.id, name)) return NextResponse.json({ error: `There is already a folder called "${name}".` }, { status: 409 });
  const user = await currentUser();
  const [row] = await db.insert(folders).values({ brandId: brand.id, name, createdBy: user?.id ?? null }).returning();
  return NextResponse.json({ folder: { id: row.id, name: row.name } }, { status: 201 });
}
