import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { addStyleToTemplate, creatorStyle } from '@/lib/social/creatorStyle';

/**
 * A creator's style from 3–5 of their analysed videos (lib/social/creatorStyle.ts):
 * JSON { projectIds, templateId? } → 200 { videos, traits: [{ name, verdict, values, summary }], notes, templateNotes? }.
 * With templateId the STEADY lines go into that template's notes (replacing an earlier
 * creator-style block), where every clone's frame and clip checks read them.
 */
export async function POST(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { projectIds?: unknown; templateId?: unknown } | null;
  const ids = (Array.isArray(body?.projectIds) ? body.projectIds : []).filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x));
  const templateId = typeof body?.templateId === 'string' && /^[0-9a-f-]{36}$/i.test(body.templateId) ? body.templateId : null;
  try {
    const style = await creatorStyle(brand.id, ids);
    const templateNotes = templateId ? await addStyleToTemplate(brand.id, templateId, style) : undefined;
    return NextResponse.json({ ...style, ...(templateNotes !== undefined ? { templateNotes } : {}) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 422 });
  }
}
