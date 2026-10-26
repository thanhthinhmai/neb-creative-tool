import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { brands } from '@/lib/db/schema';
import { save } from '@/lib/storage';
import { formFile, readUploads } from '@/lib/api/fetchUrl';

const IMAGE: Record<string, string> = { 'image/png': 'png', 'image/svg+xml': 'svg', 'image/webp': 'webp', 'image/jpeg': 'jpg' };
const FONT_EXT = /\.(woff2?|ttf|otf)$/i;
const HEX = /^#[0-9a-f]{6}$/i;

export async function GET() {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ kit: null });
  const [b] = await db.select({ kit: brands.kit, name: brands.name }).from(brands).where(eq(brands.id, brand.id));
  return NextResponse.json({ kit: b?.kit ?? null, brand: b?.name ?? '' });
}

async function stored(f: File, ext: string, kind: string): Promise<string> {
  const data = Buffer.from(await f.arrayBuffer());
  return (await save({ data, ext, key: `brand-${kind}|${createHash('sha256').update(data).digest('hex')}` })).url;
}

/**
 * The brand kit, from a form: "logo" (PNG/SVG/WebP/JPEG), "headlineFont" and
 * "bodyFont" (WOFF2/WOFF/TTF/OTF), colour fields primary/secondary/text/card,
 * and "clear" (logo, headlineFont, bodyFont) to remove one.
 */
export async function POST(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: 'bad form' }, { status: 400 });
  const [b] = await db.select({ kit: brands.kit }).from(brands).where(eq(brands.id, brand.id));
  const kit = { ...(b?.kit ?? {}) };
  kit.colors = { ...(kit.colors ?? {}) };
  kit.fonts = { ...(kit.fonts ?? {}) };

  // The file fields also take http(s) URLs, downloaded with the same limits.
  const uploads = await readUploads(async () => ({
    logo: await formFile(form, 'logo', { kind: 'image', maxBytes: 5 * 1024 * 1024 }),
    headlineFont: await formFile(form, 'headlineFont', { kind: 'file', maxBytes: 8 * 1024 * 1024 }),
    bodyFont: await formFile(form, 'bodyFont', { kind: 'file', maxBytes: 8 * 1024 * 1024 }),
  }));
  if (uploads instanceof Response) return uploads;
  const logo = uploads.logo;
  if (logo instanceof File && logo.size) {
    const ext = IMAGE[logo.type];
    if (!ext || logo.size > 5 * 1024 * 1024) return NextResponse.json({ error: 'The logo must be a PNG, SVG, WebP or JPEG under 5MB.' }, { status: 400 });
    kit.logoUrl = await stored(logo, ext, 'logo');
  }
  for (const key of ['headlineFont', 'bodyFont'] as const) {
    const f = uploads[key];
    if (!(f instanceof File) || !f.size) continue;
    const m = FONT_EXT.exec(f.name);
    if (!m || f.size > 8 * 1024 * 1024) return NextResponse.json({ error: `"${f.name}" is not a font file (WOFF2, WOFF, TTF, OTF) under 8MB.` }, { status: 400 });
    kit.fonts[key === 'headlineFont' ? 'headline' : 'body'] = { name: f.name.replace(FONT_EXT, ''), url: await stored(f, m[1].toLowerCase(), 'font') };
  }
  for (const c of ['primary', 'secondary', 'text', 'card'] as const) {
    const v = String(form.get(c) ?? '').trim();
    if (v && HEX.test(v)) kit.colors[c] = v;
    else if (form.has(c) && !v) delete kit.colors[c];
  }
  for (const what of form.getAll('clear').map(String)) {
    if (what === 'logo') kit.logoUrl = null;
    if (what === 'headlineFont') kit.fonts.headline = null;
    if (what === 'bodyFont') kit.fonts.body = null;
  }
  // Nothing left in it: no kit at all (the editors offer it only when there is one).
  const empty = !kit.logoUrl && !Object.values(kit.colors ?? {}).some(Boolean) && !kit.fonts?.headline && !kit.fonts?.body;
  await db.update(brands).set({ kit: empty ? null : kit }).where(eq(brands.id, brand.id));
  return NextResponse.json({ kit: empty ? null : kit });
}
