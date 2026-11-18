// A template video in two steps, so the adapted words can be read and fixed before anything is drawn:
//   step 1: npx tsx --env-file=.env.local scripts/qc-arena/template-adapt.ts adapt <templateId> "<productName>" <facts.txt> <out.json> <photo>...
//           → project (status adapting) + adaptTemplate's answer in out.json
//   step 2: npx tsx --env-file=.env.local scripts/qc-arena/template-adapt.ts run <projectId> <adapted.json> <imageProvider> <videoProvider> [sets.json]
//           → createRunFromTemplate (sets.json: { "<shot index>": "new set" } — templateFrameInstruction)
import { readFileSync, writeFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { db, pool } from '../../lib/db';
import { socialProjects, socialTemplates } from '../../lib/db/schema';
import { adaptTemplate } from '../../lib/social/analyze';
import { createRunFromTemplate } from '../../lib/social/build';
import { save } from '../../lib/storage';

const LETTERING = 'All lettering and numbers are stitched tackle-twill appliqué (sewn-on twill with zig-zag stitching along every edge).';

(async () => {
  const [step, ...a] = process.argv.slice(2);
  if (step === 'adapt') {
    const [templateId, productName, factsFile, out, ...files] = a;
    const facts = readFileSync(factsFile, 'utf8').trim();
    const [t] = await db.select().from(socialTemplates).where(eq(socialTemplates.id, templateId));
    const photos: { url: string }[] = [];
    for (const f of files) photos.push({ url: (await save({ data: readFileSync(f), ext: 'jpg', key: `product-photo|${f}|${Date.now()}` })).url });
    const [p] = await db.insert(socialProjects).values({
      brandId: t.brandId, name: `${productName} · template`, productName, brief: LETTERING, aspectRatio: t.aspectRatio, styleId: t.styleId,
      referenceVideoUrl: t.referenceVideoUrl, sourceUrl: t.sourceUrl, durationS: t.durationS, photos, audioSource: t.audioSource, musicUrl: t.musicUrl,
      adKind: t.adKind, referenceTranscript: t.referenceTranscript, voiceId: t.voiceId, templateId: t.id, productFacts: `${facts}\n${LETTERING}`, status: 'adapting',
    }).returning({ id: socialProjects.id });
    console.log('project', p.id, photos.map((x) => x.url).join(' '));
    const adapted = await adaptTemplate({
      exampleProduct: t.exampleProduct,
      shots: t.shots.map((s) => ({ index: s.index, view: s.view, endView: s.endView, motion: s.motion, overlayText: s.overlayText, framing: s.framing ?? null, endFraming: s.endFraming ?? null, lessons: s.qcNotes?.trim() || null })),
      productName, brief: null, attributes: `${facts}\n${LETTERING}`, photos: photos.map((x) => x.url),
    });
    writeFileSync(out, JSON.stringify({ projectId: p.id, ...adapted }, null, 1));
    console.log('adapted →', out);
  } else if (step === 'run') {
    const [projectId, adaptedFile, imageProvider, videoProvider, setsFile] = a;
    const adapted = JSON.parse(readFileSync(adaptedFile, 'utf8'));
    const sets = setsFile ? JSON.parse(readFileSync(setsFile, 'utf8')) : undefined;
    const { runId } = await createRunFromTemplate(projectId, adapted, { imageProvider, videoProvider }, { sets });
    console.log('RUN', runId);
  } else throw new Error('step: adapt | run');
  await pool.end();
  process.exit(0);
})().catch(async (e) => { console.error('FAIL', e instanceof Error ? e.stack : e); await pool.end().catch(() => {}); process.exit(1); });
