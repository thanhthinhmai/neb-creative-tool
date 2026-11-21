// Flow cap logic against the cap copy (no Flow needed). Read-only except previewAutoFix's
// dry sweep, which may store its rounds on the copy's runs (never queues a job).
//   npx tsx docs/ui-test/cap/flowcap-check.ts <runId> [<runId> ...]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const base = path.join(os.tmpdir(), 'ct-uitest', 'cap', 'data');
const port = [...fs.readFileSync(path.join(base, 'logs', 'desktop.log'), 'utf8').matchAll(/database on 127\.0\.0\.1:(\d+)/g)].pop()![1];
const pw = fs.readFileSync(path.join(base, 'db', 'password'), 'utf8').trim();
process.env.DATABASE_URL = `postgres://creative:${encodeURIComponent(pw)}@127.0.0.1:${port}/creative`;
process.env.APP_DATA_DIR = base;
void (async () => {
  const { flowClipCredits, flowGenerationCredits } = await import('../../../lib/providers/flowCredits');
  const { flowCreditsOf } = await import('../../../lib/queue/editorOps');
  const { runFlowCredits, flowCapProblem, previewAutoFix } = await import('../../../lib/queue/autoFix');
  const { readAutoFixSettings } = await import('../../../lib/settings/autoFix');
  const { getSetting } = await import('../../../lib/settings/general');
  console.log('settings: flowCredits cap', readAutoFixSettings().flowCredits, 'maxTries', readAutoFixSettings().maxTries, 'VIDEO_PROVIDER', getSetting('VIDEO_PROVIDER'));
  console.log('pure: Omni1.2 4s', flowClipCredits('Omni 1.2 Flash', 4), '| Omni1.2 5s', flowClipCredits('Omni 1.2 Flash', 5), '| Veo Fast', flowClipCredits('Veo 3.1 - Fast', 4), '| unknown 4s', flowClipCredits('Nope', 4));
  console.log('gen: fal video', flowGenerationCredits({ videoChoice: 'fal', imageChoice: 'openai', genLength: 4, video: true, frames: 2 }),
    '| flow@acct', flowGenerationCredits({ videoChoice: 'flow:Veo 3.1 - Lite@flow-2', imageChoice: 'flow:Nano Banana Pro', genLength: 4, video: true, frames: 2 }),
    '| frame only on flow image', flowGenerationCredits({ videoChoice: 'flow:Veo 3.1 - Fast', imageChoice: 'flow:Nano Banana Pro', genLength: 4, video: false, frames: 2 }));
  const seg = { genLength: 4, needsEndFrame: true };
  console.log('flowCreditsOf: run fal', flowCreditsOf(seg, { imageProvider: null, videoProvider: 'fal' }, { mode: 'video_only' }),
    '| run null (default)', flowCreditsOf(seg, { imageProvider: null, videoProvider: null }, { mode: 'video_only' }),
    '| run flow:Veo Fast, switched to grok', flowCreditsOf(seg, { imageProvider: null, videoProvider: 'flow:Veo 3.1 - Fast' }, { mode: 'video_only', videoProvider: 'grok' }),
    '| run fal, frame only', flowCreditsOf(seg, { imageProvider: null, videoProvider: 'flow:Veo 3.1 - Fast' }, { mode: 'frame_and_video', frameOnly: true }));
  for (const id of process.argv.slice(2)) {
    console.log(`\n== run ${id.slice(0, 8)}: used ${await runFlowCredits(id)} Flow credits; next 20 -> ${await flowCapProblem(id, 20)}`);
    if (process.env.PREVIEW) {
      const p = await previewAutoFix(id);
      console.log('preview stage', p.stage, 'waiting', p.waiting);
      for (const r of p.plan) console.log(' ', JSON.stringify(r));
    }
  }
  process.exit(0);
})();
