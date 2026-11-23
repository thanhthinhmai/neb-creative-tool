/**
 * Tune the measured clip checks (lib/social/clipMeasure.ts MEASURE_LIMITS) on
 * clips whose verdict the user gave: the Rays takes of the calibration
 * (scripts/check-qc-calibration.ts, accepted and rejected) and the clips of the
 * QC eval (docs/qc-eval/cases.json: the accepted runs and the Rays takes).
 * Measured once, no AI, then judged under each set of limits tried: how many
 * accepted clips a set marks red (false alarms) and how many rejected ones it
 * still catches.
 *
 *   DATABASE_URL=<creative_eval> npx tsx --env-file=.env.local scripts/tune-clip-measure.ts
 *
 * The eval's runs live in the restored database creative_eval (see the eval's
 * notes); without it only the calibration takes are measured.
 */
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { run as ffmpeg } from '../lib/render/ffmpeg';
import { localPath } from '../lib/storage';
import { MEASURE_LIMITS, measureClip, measureIssues, type ClipMeasure, type MeasureLimits } from '../lib/social/clipMeasure';

const G = path.join(process.cwd(), 'public', 'generated');
const REF = path.join(G, 'b6e6552f0dee060e87c32b2d.mp4');

interface Sample {
  name: string;
  accepted: boolean;
  m: ClipMeasure;
}

/** The calibration's takes (same list as scripts/check-qc-calibration.ts). */
const RAYS: { name: string; file: string | [string, number, number]; startS: number; seconds: number; person?: boolean; accepted: boolean }[] = [
  { name: 'Rays 1 accepted', file: '7ae4db546364a2f888c2e708', startS: 0, seconds: 2.8, accepted: true },
  { name: 'Rays 2 accepted', file: '720d2a999960eeb5366973d9', startS: 2.8, seconds: 0.9, accepted: true },
  { name: 'Rays 2 rejected (3× too fast)', file: '0dc5cd3dab87e08c3b3a9690', startS: 2.8, seconds: 0.9, accepted: false },
  { name: 'Rays 2 rejected (hardly moves)', file: '9c53021082a2288da2080525', startS: 2.8, seconds: 0.9, accepted: false },
  { name: 'Rays 3 accepted', file: '8f7baa9a2ff1b578b9cb5664', startS: 3.7, seconds: 1.6, accepted: true },
  { name: 'Rays 3 rejected (keeps moving)', file: 'b25920026ffa5bc508962060', startS: 3.7, seconds: 1.6, accepted: false },
  { name: 'Rays 4 accepted', file: '3ab700409806d3ba5b787b9b', startS: 5.3, seconds: 2.033, accepted: true },
  { name: 'Rays 4 rejected (wobble + jump)', file: '5c86829f2c336251776043a7', startS: 5.3, seconds: 2.033, accepted: false },
  { name: 'Rays 4 rejected (whole clip squeezed)', file: ['041beb00b03316438fe29a4f', 0, 8], startS: 5.3, seconds: 2.033, accepted: false },
  { name: 'Rays 5 accepted', file: 'da396efb9ea56a33c839ce9e', startS: 7.333, seconds: 6.017, person: true, accepted: true },
  { name: 'Rays 5 rejected (drift)', file: ['3895968f29017b911a5dc962', 0, 6], startS: 7.333, seconds: 6.017, person: true, accepted: false },
];

async function rays(dir: string): Promise<Sample[]> {
  if (!existsSync(REF)) return [];
  const out: Sample[] = [];
  for (const t of RAYS) {
    let file: string;
    if (typeof t.file === 'string') file = path.join(G, `${t.file}.mp4`);
    else {
      const [raw, a, b] = t.file;
      file = path.join(dir, `${raw}.mp4`);
      await ffmpeg(['-ss', String(a), '-t', String(b - a), '-i', path.join(G, `${raw}.mp4`), '-an', '-vf', `setpts=(PTS-STARTPTS)*${t.seconds}/${b - a},fps=24`, '-t', String(t.seconds), file]);
    }
    const m = await measureClip(file, t.seconds, { file: REF, startS: t.startS }, { person: t.person });
    if (m) out.push({ name: t.name, accepted: t.accepted, m });
  }
  return out;
}

/** The eval's clip cases of accepted runs (the Rays ones are the calibration's already). */
async function evalClips(): Promise<Sample[]> {
  const { db } = await import('../lib/db');
  const { segments } = await import('../lib/db/schema');
  const { qcReferenceFor } = await import('../lib/social/clipQc');
  const cases = JSON.parse(await readFile('docs/qc-eval/cases.json', 'utf8')) as { stage: string; label: string; segmentId: string; videoUrl?: string; why: string; source: string }[];
  const out: Sample[] = [];
  for (const c of cases.filter((x) => x.stage === 'clip' && x.source === 'accepted run')) {
    const [seg] = await db.select().from(segments).where(eq(segments.id, c.segmentId)).catch(() => []);
    const file = c.videoUrl ? localPath(c.videoUrl) : null;
    if (!seg || !file || !existsSync(file)) continue;
    const refUrl = await qcReferenceFor(seg.runId).catch(() => null);
    const ref = refUrl ? localPath(refUrl) : null;
    if (!ref) continue;
    const m = await measureClip(file, seg.endS - seg.startS, { file: ref, startS: seg.refStartS ?? seg.startS }, { person: seg.shotType === 'character' });
    if (m) out.push({ name: `${c.why} shot ${seg.index + 1}`, accepted: c.label === 'ok', m });
  }
  return out;
}

const red = (m: ClipMeasure, L: MeasureLimits) => measureIssues(m, L).filter((i) => i.severity === 'severe' && i.kind !== 'other');

function score(samples: Sample[], L: MeasureLimits) {
  const ok = samples.filter((s) => s.accepted);
  const bad = samples.filter((s) => !s.accepted);
  return { falseAlarms: ok.filter((s) => red(s.m, L).length).length, ok: ok.length, caught: bad.filter((s) => red(s.m, L).length).length, bad: bad.length };
}

async function main() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tune-measure-'));
  try {
    const calib = await rays(dir);
    const evals = await evalClips();
    const all = [...calib, ...evals];
    console.log(`measured: ${calib.length} calibration takes, ${evals.length} eval clips of accepted runs\n`);
    for (const s of all) {
      const m = s.m;
      const why = red(m, MEASURE_LIMITS).map((i) => i.kind.replace('_mismatch', '')).join('+') || '-';
      console.log(`${s.accepted ? 'OK ' : 'BAD'} ${s.name.padEnd(46).slice(0, 46)} ${m.seconds.toFixed(2)}s person=${m.person ? 1 : 0} amount ${m.amount} timing ${m.timingS} tail ${m.tailOurs}/${m.tailRef} edges ${m.edgesOurs}/${m.edgesRef} drift ${m.drift} jumps ${m.jumps.length} still=${m.stillReference ? 1 : 0} | red now: ${why}`);
    }
    // Candidate limits: one knob at a time, then together.
    const tries: [string, Partial<MeasureLimits>][] = [
      ['now', {}],
      ['amountMax 3.0', { amountMax: 3.0 }],
      ['amountMax 3.5', { amountMax: 3.5 }],
      ['timingRel 0.16', { timingRel: 0.16 }],
      ['timingAbs 0.3', { timingAbs: 0.3 }],
      ['timing 0.3 / 0.16', { timingAbs: 0.3, timingRel: 0.16 }],
      ['amount 3.5 + timing 0.3/0.16', { amountMax: 3.5, timingAbs: 0.3, timingRel: 0.16 }],
      ['amount 3.5 + timing 0.35/0.18', { amountMax: 3.5, timingAbs: 0.35, timingRel: 0.18 }],
      ['amount 4 + timing 0.35/0.18', { amountMax: 4, timingAbs: 0.35, timingRel: 0.18 }],
    ];
    console.log('\nlimits tried                      calibration (false / caught)   eval accepted (false)   all accepted (false)');
    for (const [label, patch] of tries) {
      const L = { ...MEASURE_LIMITS, ...patch } as MeasureLimits;
      const c = score(calib, L);
      const e = score(evals, L);
      const a = score(all, L);
      console.log(`${label.padEnd(34)} ${`${c.falseAlarms}/${c.ok} false, ${c.caught}/${c.bad} caught`.padEnd(30)} ${`${e.falseAlarms}/${e.ok}`.padEnd(23)} ${a.falseAlarms}/${a.ok}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
