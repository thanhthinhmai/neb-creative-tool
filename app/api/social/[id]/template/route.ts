import { NextResponse } from 'next/server';
import { saveTemplateFromProject } from '@/lib/social/template';
import { notFound, socialInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

/** Save this project's finished run as a template. Body: { name, description?, productKind? }. */
async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await socialInBrand(id))) return notFound('Social project not found');
  const body = await req.json().catch(() => ({}));
  try {
    const { id: templateId } = await saveTemplateFromProject({
      projectId: id,
      name: String(body?.name ?? ''),
      description: typeof body?.description === 'string' ? body.description : null,
      productKind: typeof body?.productKind === 'string' ? body.productKind : null,
    });
    return NextResponse.json({ templateId }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: message === 'Social project not found' ? 404 : 400 });
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
