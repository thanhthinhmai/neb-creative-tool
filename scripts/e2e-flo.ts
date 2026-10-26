/**
 * End-to-end exercise of Flo: skills, grounding tools, artifacts, credits.
 * Run: npm run e2e:flo
 *
 * Runs the REAL tools against the real database — only the model's turn is
 * mocked. So this catches a broken tool, a broken grounding path, or a credit
 * leak, which is most of what can actually go wrong here.
 */
import { currentPriceSheet } from '../lib/domain/priceSheet';
import { desc, eq, and } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { conversations, documents } from '../lib/db/schema';
import * as credits from '../lib/db/credits';
import { runFlo } from '../lib/flo/agent';
import { SKILLS, extractSkill, getSkill } from '../lib/flo/skills';
import { CREATE_MODES, getCreateMode } from '../lib/flo/create';
import { buildHistory } from '../lib/flo/history';
import { FLO_TOOLS } from '../lib/flo/tools';
// One generated image, at vendor price × markup — what flo's image tool charges.
const IMAGE_CREDITS = (() => {
  const p = currentPriceSheet();
  return Math.round(p.imageUsd * p.markup * 1000) / 1000;
})();
import { testBrand } from './_harness';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

async function main() {
  // This suite asserts on the ledger, so it charges for its own run regardless
  // of the app default (off — see lib/domain/billing.ts).
  process.env.BILLING = 'on';
  process.env.FLO = 'mock';
  // Pinned explicitly, not via MEDIA_PROVIDERS: pick() reads the per-service
  // var FIRST, so a TTS_PROVIDER=elevenlabs in .env.local silently made this
  // test call the real API and spend real credits.
  process.env.MEDIA_PROVIDERS = 'mock';
  process.env.TTS_PROVIDER = 'mock';
  process.env.IMAGE_PROVIDER = 'mock';
  process.env.VIDEO_PROVIDER = 'mock';

  // Its OWN brand, never the user's. This test deletes brand_briefs to exercise
  // the ungrounded path, and pointing that at a real brand wiped the real Brand
  // Brief — the document every other skill reads — on every test run.
  const brand = await testBrand();
  console.log(`\nbrand: ${brand.name} (${brand.slug})\n`);

  // ── Skill registry ───────────────────────────────────────────────────────
  const slashes = SKILLS.map((s) => s.slash);
  check('every skill has a unique slash command', new Set(slashes).size === slashes.length);
  check('every skill has a real prompt', SKILLS.every((s) => s.prompt.length > 200));
  check(
    'skills that save say so in their prompt',
    SKILLS.filter((s) => s.saves).every((s) => s.prompt.includes('save_document')),
  );
  check('create modes are distinct', new Set(CREATE_MODES.map((c) => c.id)).size === CREATE_MODES.length);

  const parsed = extractSkill('/angles supplement for women over 40');
  check('slash command selects a skill', parsed.skill?.id === 'angles', parsed.skill?.id ?? 'none');
  check('the rest of the message survives', parsed.rest === 'supplement for women over 40');
  check('an unknown slash is left alone', extractSkill('/nope hello').skill === null);
  check('plain text is left alone', extractSkill('write me hooks').skill === null);
  check('visual-direction skill exists for the Script→Ads handoff', Boolean(getSkill('/visual-direction')));

  // ── What a skill actually becomes on the way to the model ────────────────
  //
  // The menu selecting a skill is not the feature; the brief reaching the model
  // is. This is a multi-turn thread on purpose — the first version of this code
  // was correct on turn one and corrupted every earlier turn from turn two on,
  // which no single-turn test could see.
  const thread = [
    { role: 'user' as const, content: [{ type: 'text', text: '/angles capsules for women over 40' }], skill: 'angles' },
    { role: 'assistant' as const, content: [{ type: 'text', text: 'Twelve angles…' }], skill: null },
    { role: 'user' as const, content: [{ type: 'text', text: '/hooks hooks for angle 3' }], skill: 'hooks' },
  ];
  const built = buildHistory({ stored: thread, createMode: 'document' });
  const first = String(built[0].content);
  const last = String(built[2].content);
  const anglesPrompt = getSkill('angles')!.prompt.slice(0, 60);
  const hooksPrompt = getSkill('hooks')!.prompt.slice(0, 60);

  check('the skill brief reaches the model, not just the menu', first.includes(anglesPrompt));
  check('the slash command is stripped before the model sees it', !first.startsWith('/angles'));
  check("turn 1 keeps its OWN text on turn 3", first.includes('capsules for women over 40'));
  check('each turn carries only its own brief', last.includes(hooksPrompt) && !last.includes(anglesPrompt));
  check('create mode applies to the last turn only', !first.includes(getCreateMode('document')!.instruction));

  const [convo] = await db
    .insert(conversations)
    .values({ brandId: brand.id, title: 'e2e flo' })
    .returning();
  const ctx = { brandId: brand.id, brandName: brand.name, conversationId: convo.id };

  // ── Grounding: no brief -> Flo must refuse to invent ─────────────────────
  await db
    .delete(documents)
    .where(and(eq(documents.brandId, brand.id), eq(documents.kind, 'brand_brief')));

  const ungrounded = await FLO_TOOLS.read_brand_voice.run({}, { ...ctx, onActivity: () => {} });
  check(
    'with no brand brief the tool tells the model NOT to invent',
    ungrounded.includes('NO BRAND BRIEF') && ungrounded.includes('Do not invent'),
  );

  await db.insert(documents).values({
    brandId: brand.id,
    kind: 'brand_brief',
    title: `${brand.name} — Brand Brief (fixture)`,
    body: '## Mechanism\nBeef organ concentrate.\n\n## Proof\nUNKNOWN — needs input from the brand.',
  });
  const grounded = await FLO_TOOLS.read_brand_voice.run({}, { ...ctx, onActivity: () => {} });
  check('with a brief saved the tool returns it', grounded.includes('Beef organ concentrate'));

  const projectFiles = await FLO_TOOLS.scan_project_files.run({}, { ...ctx, onActivity: () => {} });
  check(
    'project files expose the scripts that actually shipped',
    projectFiles.includes('script:') || projectFiles.includes('No runs'),
  );

  // ── A full turn ──────────────────────────────────────────────────────────
  const before = await credits.balance(brand.id);
  const activity: string[] = [];
  let text = '';
  let done = false;

  for await (const event of runFlo({
    ctx,
    history: [{ role: 'user', content: 'Write the brand brief.' }],
    transcript: 'User: Write the brand brief.',
    hint: { skill: 'brand', createMode: 'document' },
  })) {
    if (event.type === 'activity') activity.push(event.label);
    else if (event.type === 'text') text += event.delta;
    else if (event.type === 'done') done = true;
    else if (event.type === 'error') check('no error during the turn', false, event.message);
  }

  check('the turn completes', done);
  check('text streamed', text.length > 50, `${text.length} chars`);
  check('a mock turn is labelled as one', activity[0] === 'MOCK — no model was called', activity[0]);
  check('activity chips were emitted', activity.length >= 5, activity.join(' · '));
  check(
    'the brand voice chip names the brand, as the UI shows',
    activity[1] === `Reading ${brand.name}'s brand voice…`,
    activity[1],
  );
  check(
    'a mock turn never fabricates an editorial judgement',
    !/full brief|both there|grounded, not guessed/i.test(text),
    text.slice(0, 60),
  );
  check(
    'grounding tools ran before writing',
    activity.slice(0, 4).join('|').includes('Scanning Project files…'),
  );
  check(
    'reading the brand costs nothing',
    (await credits.balance(brand.id)) === before,
    'no credits spent on text',
  );

  const saved = await db
    .select()
    .from(documents)
    .where(eq(documents.conversationId, convo.id))
    .orderBy(desc(documents.createdAt));
  check('the turn left a document behind', saved.length === 1, saved[0]?.title ?? 'none');
  check('the document is attached to this conversation', saved[0]?.conversationId === convo.id);

  // ── Media artifacts are charged ──────────────────────────────────────────
  const beforeImage = await credits.balance(brand.id);
  const result = await FLO_TOOLS.generate_image.run(
    { prompt: 'a capsule on a kitchen counter', aspect_ratio: '9:16', title: 'e2e image' },
    { ...ctx, onActivity: () => {} },
  );
  check('image generation reports back to the model', result.includes('saved as artifact'));
  check(
    'image generation is charged at the frame rate',
    Math.abs(beforeImage - (await credits.balance(brand.id)) - IMAGE_CREDITS) < 0.001,
  );
  const media = await db
    .select()
    .from(documents)
    .where(and(eq(documents.conversationId, convo.id), eq(documents.kind, 'image')));
  check('the image is saved as an artifact with a url', Boolean(media[0]?.mediaUrl));

  // ── Flo cannot touch the run pipeline ────────────────────────────────────
  const toolNames = Object.keys(FLO_TOOLS);
  check(
    'Flo has no tool that can start or edit a run',
    !toolNames.some((n) => /run|segment|regenerate|replace/i.test(n)),
    toolNames.join(', '),
  );

  await db.delete(conversations).where(eq(conversations.id, convo.id));

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
