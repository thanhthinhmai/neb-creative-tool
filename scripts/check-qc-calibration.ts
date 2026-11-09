/**
 * The measured clip checks (lib/social/clipMeasure.ts) against takes a person
 * already judged, from the Rays Díaz 2 clone (run 9f7f78a6, reference: the
 * southernjerseyvault puffer-vest TikTok). A take the user accepted must not
 * come out red; a take they rejected for its motion must. Run after changing
 * any limit in MEASURE_LIMITS:
 *
 *   npm run check:qc-calibration
 *
 * Needs that run's files in public/generated (skipped when they are missing).
 */
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run as ffmpeg } from '../lib/render/ffmpeg';
import { measureClip, measureIssues } from '../lib/social/clipMeasure';

const G = path.join(process.cwd(), 'public', 'generated');
const REF = path.join(G, 'b6e6552f0dee060e87c32b2d.mp4');

interface Case {
  name: string;
  file: string | (() => Promise<string>);
  startS: number;
  seconds: number;
  person?: boolean;
  accepted: boolean;
  why: string;
}

let dir = '';
/** A rejected take that only existed as a cut of the vendor clip. */
const cut = (raw: string, fromS: number, toS: number, seconds: number) => async () => {
  const out = path.join(dir, `${raw}-${fromS}-${toS}.mp4`);
  await ffmpeg(['-ss', String(fromS), '-t', String(toS - fromS), '-i', path.join(G, `${raw}.mp4`), '-an', '-vf', `setpts=(PTS-STARTPTS)*${seconds}/${toS - fromS},fps=24`, '-t', String(seconds), out]);
  return out;
};

const CASES: Case[] = [
  { name: 'shot 1 accepted', file: '7ae4db546364a2f888c2e708', startS: 0, seconds: 2.8, accepted: true, why: 'back drops in, turns to the front (no drop-in: reported, not red)' },
  { name: 'shot 2 accepted', file: '720d2a999960eeb5366973d9', startS: 2.8, seconds: 0.9, accepted: true, why: 'seconds 1.6–2.7 of the vendor clip' },
  { name: 'shot 2 rejected', file: '0dc5cd3dab87e08c3b3a9690', startS: 2.8, seconds: 0.9, accepted: false, why: 'seconds 0–2.7 squeezed 3×: far too fast (the user: "shot 2 sai")' },
  { name: 'shot 2 rejected', file: '9c53021082a2288da2080525', startS: 2.8, seconds: 0.9, accepted: false, why: 'seconds 0–1.1: hardly moves' },
  { name: 'shot 3 accepted', file: '8f7baa9a2ff1b578b9cb5664', startS: 3.7, seconds: 1.6, accepted: true, why: 'pull-back, then hold' },
  { name: 'shot 3 rejected', file: 'b25920026ffa5bc508962060', startS: 3.7, seconds: 1.6, accepted: false, why: 'whole clip squeezed: keeps moving after the pull-back' },
  { name: 'shot 4 accepted', file: '3ab700409806d3ba5b787b9b', startS: 5.3, seconds: 2.033, accepted: true, why: 'turn stitched to a still stretch' },
  { name: 'shot 4 rejected', file: '5c86829f2c336251776043a7', startS: 5.3, seconds: 2.033, accepted: false, why: 'wobbles back and jumps to another background at the end' },
  { name: 'shot 4 rejected', file: cut('041beb00b03316438fe29a4f', 0, 8, 2.0333), startS: 5.3, seconds: 2.033, accepted: false, why: 'the whole vendor clip squeezed: wobble + jump' },
  { name: 'shot 5 accepted', file: 'da396efb9ea56a33c839ce9e', startS: 7.333, seconds: 6.017, person: true, accepted: true, why: 'Grok take with the drift shifted back' },
  { name: 'shot 5 rejected', file: cut('3895968f29017b911a5dc962', 0, 6, 6.017), startS: 7.333, seconds: 6.017, person: true, accepted: false, why: 'Grok drifts the man to the centre' },
];

async function main() {
  if (!existsSync(REF)) {
    console.log('skipped: the Rays reference is not in public/generated');
    return;
  }
  dir = await mkdtemp(path.join(os.tmpdir(), 'qc-cal-'));
  let wrong = 0;
  try {
    for (const c of CASES) {
      const file = typeof c.file === 'string' ? path.join(G, `${c.file}.mp4`) : await c.file().catch(() => '');
      if (!file || !existsSync(file)) {
        console.log(`  skip  ${c.name}: file missing`);
        continue;
      }
      const m = await measureClip(file, c.seconds, { file: REF, startS: c.startS }, { person: c.person });
      const issues = m ? measureIssues(m) : [];
      const red = issues.some((i) => i.severity === 'severe');
      const ok = red !== c.accepted;
      if (!ok) wrong++;
      console.log(`  ${ok ? 'ok  ' : 'WRONG'} ${c.name} → ${red ? 'red' : 'not red'} (${c.why})${!ok || red ? `\n        ${issues.map((i) => `[${i.severity}] ${i.note}`).join('\n        ')}` : ''}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  if (wrong) {
    console.error(`\n${wrong} take(s) judged unlike the user.`);
    process.exit(1);
  }
  console.log('\nOK: every take judged as the user judged it.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
