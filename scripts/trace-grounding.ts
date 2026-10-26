/**
 * What can Flo actually read right now? Run: npm run trace:grounding
 *
 * Calls the real grounding tools against the real brand and prints exactly what
 * comes back — the bytes the model sees, not a database dump. Output quality is
 * downstream of this and almost nothing else, so it is worth being able to look
 * at it directly.
 */
import { desc, eq, ne } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { brands, documents } from '../lib/db/schema';
import { FLO_TOOLS } from '../lib/flo/tools';
import { HARNESS_SLUG } from './_harness';

function box(title: string) {
  console.log(`\n${'═'.repeat(72)}\n${title}\n${'═'.repeat(72)}`);
}

function quote(text: string, lines = 12) {
  const out = text.split('\n').slice(0, lines);
  console.log(out.map((l) => `  │ ${l.slice(0, 100)}`).join('\n'));
  const rest = text.split('\n').length - lines;
  if (rest > 0) console.log(`  │ … ${rest} more lines (${text.length} chars total)`);
}

async function main() {
  // The same brand the app picks — never the harness.
  const [brand] = await db
    .select()
    .from(brands)
    .where(ne(brands.slug, HARNESS_SLUG))
    .orderBy(brands.createdAt)
    .limit(1);
  if (!brand) throw new Error('No real brand. Run: npm run seed');

  const ctx = {
    brandId: brand.id,
    brandName: brand.name,
    conversationId: '00000000-0000-0000-0000-000000000000',
    onActivity: () => {},
  };
  console.log(`\nbrand: ${brand.name} (${brand.slug})`);

  // ── 1. The brand brief ───────────────────────────────────────────────────
  box('1. read_brand_voice  — read FIRST by every skill');
  const brief = await FLO_TOOLS.read_brand_voice.run({}, ctx);
  quote(brief, 16);

  // ── 2. Saved documents ───────────────────────────────────────────────────
  box('2. scan_documents  — the index the model browses');
  const index = await FLO_TOOLS.scan_documents.run({}, ctx);
  quote(index, 30);

  // ── 3. Project files ─────────────────────────────────────────────────────
  box('3. scan_project_files  — scripts that actually shipped');
  const project = await FLO_TOOLS.scan_project_files.run({}, ctx);
  quote(project, 20);

  // ── 4. Every document, opened ────────────────────────────────────────────
  box('4. read_document  — each document, opened in full');
  const docs = await db
    .select()
    .from(documents)
    .where(eq(documents.brandId, brand.id))
    .orderBy(desc(documents.updatedAt));

  if (docs.length === 0) console.log('  (none)');
  for (const d of docs) {
    const body = await FLO_TOOLS.read_document.run({ id: d.id }, ctx);
    const headings = (d.body.match(/^#{1,3} .+$/gm) ?? []).map((h) => h.replace(/^#+\s*/, ''));
    console.log(`\n  ${d.kind} · ${d.body.length} chars · "${d.title}"`);
    if (headings.length) {
      console.log(`    sections: ${headings.slice(0, 10).join(' · ')}${headings.length > 10 ? ' · …' : ''}`);
    }
    console.log(`    opens with: ${body.split('\n').filter(Boolean)[2]?.slice(0, 90) ?? '(empty)'}`);
  }

  // ── 5. The verdict ───────────────────────────────────────────────────────
  box('5. Verdict');
  const hasBrief = !brief.startsWith('NO BRAND BRIEF');
  const briefLen = hasBrief ? docs.find((d) => d.kind === 'brand_brief')?.body.length ?? 0 : 0;
  const research = docs.filter((d) => d.kind === 'research');
  const hasProject = !project.startsWith('No runs');

  const rows: [string, boolean, string][] = [
    ['Brand brief', hasBrief && briefLen > 500, hasBrief ? `${briefLen} chars` : 'MISSING'],
    ['Research documents', research.length > 0, `${research.length}`],
    ['Project files (shipped scripts)', hasProject, hasProject ? 'present' : 'none'],
  ];
  for (const [label, ok, detail] of rows) {
    console.log(`  ${ok ? '✓' : '✗'}  ${label.padEnd(32)} ${detail}`);
  }

  console.log('');
  if (!hasBrief) {
    console.log('  The brand brief is the one that matters. Without it every skill is');
    console.log('  writing from the model\'s general knowledge of the category, not from');
    console.log('  this brand — and read_brand_voice returns an instruction NOT to invent,');
    console.log('  so Flo will hedge every brand-specific claim rather than assert it.');
    console.log('\n  Fix: open /flo and run  /brand');
  } else if (briefLen <= 500) {
    console.log(`  The brand brief exists but is only ${briefLen} chars — too thin to ground`);
    console.log('  mechanism, proof, customer and voice. Re-run /brand.');
  }
  if (!hasProject) {
    console.log('\n  No project files. Once real runs exist, their scripts become the best');
    console.log('  evidence of how this brand actually sounds — better than any brief.');
  }
  console.log('');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
