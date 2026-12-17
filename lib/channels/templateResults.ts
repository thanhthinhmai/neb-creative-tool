import { sql } from 'drizzle-orm';
import { db } from '../db';
import { medianOf, medianReal, verdictOf } from './report';

/**
 * How each template's videos did once posted on our channels, all time: the
 * posts linked to a run whose project was made from the template, their median
 * views and ×median score (against each post's own channel), outliers, and a
 * verdict once there are enough posts (lib/channels/report.ts verdictOf):
 * "works" from ×1.5, "weak" under ×0.6. Shown on the Templates page.
 */

export interface TemplateResults {
  posts: number;
  medianViews: number | null;
  medianScore: number | null;
  outliers: number;
  verdict: 'works' | 'weak' | null;
}

type Raw = Record<string, unknown>;
const rowsOf = (res: unknown): Raw[] => (res as { rows?: Raw[] }).rows ?? (res as Raw[]);
const num = (v: unknown): number | null => (v == null ? null : Number(v));

export async function templateResults(brandId: string): Promise<Map<string, TemplateResults>> {
  const rows = rowsOf(
    await db.execute(sql`
      select p.template_id, v.views, v.score, v.outlier
      from channel_videos v
      join channels c on c.id = v.channel_id and c.kind = 'own' and c.brand_id = ${brandId}
      join lateral (select sp.template_id from social_projects sp where sp.run_id = v.run_id order by sp.created_at desc limit 1) p on true
      where v.run_id is not null and p.template_id is not null`),
  );
  const by = new Map<string, Raw[]>();
  for (const r of rows) by.set(String(r.template_id), [...(by.get(String(r.template_id)) ?? []), r]);
  const out = new Map<string, TemplateResults>();
  for (const [id, xs] of by) {
    const scores = xs.map((x) => num(x.score));
    out.set(id, {
      posts: xs.length,
      medianViews: medianOf(xs.map((x) => num(x.views))),
      medianScore: medianReal(scores),
      outliers: xs.filter((x) => x.outlier === true).length,
      verdict: verdictOf(scores),
    });
  }
  return out;
}
