/**
 * Remove test data. DRY RUN by default — pass --apply to actually delete.
 *
 *   npm run clean              show what would be removed
 *   npm run clean -- --apply   remove it
 *
 * Two separate messes:
 *
 *   the harness brand   everything the test suite creates now. Self-contained,
 *                       safe to drop whole.
 *   junk in real brands what the badly-scoped older tests left behind: documents
 *                       titled "[MOCK] …" / "Mock output for …" / "e2e image",
 *                       and runs named "e2e …" / "http smoke". Matched only by
 *                       titles the harness generated, never by anything a person
 *                       would type — but it deletes rows, so it asks first.
 */
import { and, eq, like, or, sql } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { brands, documents, runs, conversations } from '../lib/db/schema';
import { HARNESS_SLUG } from './_harness';

const APPLY = process.argv.includes('--apply');

const JUNK_DOC_TITLES = ['[MOCK]%', 'Mock output for %', 'e2e image'];
const JUNK_RUN_NAMES = ['e2e %', 'e2e', 'http smoke%', 'real planner test'];
const JUNK_CONVO_TITLES = ['e2e flo'];

/**
 * Verbatim body of the stub the old, badly-scoped e2e-flo wrote over the real
 * Brand Brief. Matched on the body rather than the title, because it was saved
 * under the real brand's real title — a brief a human wrote can never collide
 * with this exact text.
 */
const FIXTURE_BRIEF_BODY = [
  '## Mechanism',
  'Beef organ concentrate.',
  '',
  '## Proof',
  'UNKNOWN — needs input from the brand.',
].join('\n');

function junk(col: Parameters<typeof like>[0], patterns: string[]) {
  return or(...patterns.map((p) => like(col, p)))!;
}

async function main() {
  console.log(`\n${APPLY ? 'APPLYING' : 'DRY RUN — nothing will be deleted'}\n`);

  const all = await db.select().from(brands);
  const harness = all.filter((b) => b.slug === HARNESS_SLUG);
  const real = all.filter((b) => b.slug !== HARNESS_SLUG);

  // ── What is in each brand ────────────────────────────────────────────────
  for (const b of all) {
    const [{ docs }] = await db
      .select({ docs: sql<number>`count(*)::int` })
      .from(documents)
      .where(eq(documents.brandId, b.id));
    const [{ rns }] = await db
      .select({ rns: sql<number>`count(*)::int` })
      .from(runs)
      .where(eq(runs.brandId, b.id));
    console.log(
      `  ${b.slug === HARNESS_SLUG ? 'HARNESS' : 'real   '}  ${b.name.padEnd(14)} ${docs} documents, ${rns} runs`,
    );
  }

  // ── 1. The harness brand ─────────────────────────────────────────────────
  console.log('\n── harness brand ──');
  if (harness.length === 0) {
    console.log('  none — nothing to drop');
  } else {
    console.log(`  would drop brand "${harness[0].name}" and everything cascading from it`);
    if (APPLY) {
      await db.delete(brands).where(eq(brands.slug, HARNESS_SLUG));
      console.log('  dropped');
    }
  }

  // ── 2. Junk left inside real brands ──────────────────────────────────────
  console.log('\n── junk inside real brands ──');
  let total = 0;

  for (const b of real) {
    // The fixture brand_brief the old, badly-scoped e2e wrote over the real one.
    // Matched on its exact body, not its title, so a real brief can never match.
    const docPredicate = and(
      eq(documents.brandId, b.id),
      or(junk(documents.title, JUNK_DOC_TITLES), eq(documents.body, FIXTURE_BRIEF_BODY)),
    )!;

    const badDocs = await db
      .select({ id: documents.id, kind: documents.kind, title: documents.title })
      .from(documents)
      .where(docPredicate);

    const badRuns = await db
      .select({ id: runs.id, name: runs.name })
      .from(runs)
      .where(and(eq(runs.brandId, b.id), junk(runs.name, JUNK_RUN_NAMES)));

    const badConvos = await db
      .select({ id: conversations.id, title: conversations.title })
      .from(conversations)
      .where(and(eq(conversations.brandId, b.id), junk(conversations.title, JUNK_CONVO_TITLES)));

    total += badDocs.length + badRuns.length + badConvos.length;
    console.log(
      `  ${b.name}: ${badDocs.length} documents, ${badRuns.length} runs, ${badConvos.length} conversations`,
    );

    // Show a sample so nobody deletes blind.
    for (const d of badDocs.slice(0, 4)) console.log(`      doc  ${d.kind} · "${d.title}"`);
    if (badDocs.length > 4) console.log(`      doc  … and ${badDocs.length - 4} more`);
    for (const r of badRuns.slice(0, 4)) console.log(`      run  "${r.name}"`);
    if (badRuns.length > 4) console.log(`      run  … and ${badRuns.length - 4} more`);

    if (APPLY) {
      if (badDocs.length)
        await db.delete(documents).where(docPredicate);
      if (badRuns.length)
        await db.delete(runs).where(and(eq(runs.brandId, b.id), junk(runs.name, JUNK_RUN_NAMES)));
      if (badConvos.length)
        await db
          .delete(conversations)
          .where(and(eq(conversations.brandId, b.id), junk(conversations.title, JUNK_CONVO_TITLES)));
    }
  }

  // ── 3. What survives ─────────────────────────────────────────────────────
  // Re-read rather than filtering in JS. An earlier version rebuilt the SQL
  // LIKE patterns as regexes, where "[MOCK]%" turns into a character class and
  // matches nothing — so the junk it had just listed for deletion was reported
  // as kept. Ask the database what is actually there.
  console.log('\n── kept ──');
  for (const b of real) {
    const surviving = await db
      .select({ kind: documents.kind, title: documents.title, len: sql<number>`length(body)` })
      .from(documents)
      .where(eq(documents.brandId, b.id));
    for (const d of surviving) console.log(`  ${d.kind.padEnd(13)} ${d.len}c  ${d.title}`);
    if (!surviving.some((d) => d.kind === 'brand_brief' && d.len > 500)) {
      console.log('\n  ⚠ No substantial brand_brief. Run /brand in Flo — every skill reads it,');
      console.log('    and output quality depends on it more than on anything else.');
    }
  }

  console.log(
    APPLY
      ? `\nRemoved ${total} row(s) from real brands.\n`
      : `\n${total} row(s) would be removed. Re-run with --apply.\n`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
