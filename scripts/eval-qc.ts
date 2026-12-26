/**
 * QC eval: the frame and clip checks (lib/social/clipQc.ts) against takes whose
 * outcome is known, so a change to a QC prompt, model or sheet can be measured
 * instead of guessed. Nothing is written to the database.
 *
 *   npx tsx --env-file=.env.local scripts/eval-qc.ts --build           # (re)collect the cases from the DB
 *   npx tsx --env-file=.env.local scripts/eval-qc.ts --variant=new     # the checks as they are now
 *   npx tsx --env-file=.env.local scripts/eval-qc.ts --variant=old     # the checks before 2026-11-14 (lib/social/clipQcOld.ts, Opus 5)
 *
 * Cases (docs/qc-eval/cases.json; edit labels there by hand):
 *   frame bad  a frame the user had redrawn for a stated design reason (frame_history.replacedBy:
 *              "redraw: jersey length, C patch, sleeve numbers", "redraw with our talent", …)
 *   frame ok   the frame kept after that redraw, and the frames of runs the user accepted
 *   clip ok    the clips of runs the user accepted (Houston d0094b1d, Dodgers cc8052dc, Valenzuela cc5269cc)
 *   clip bad / ok  the Rays takes the user judged (scripts/check-qc-calibration.ts)
 *
 * "Red" is what the auto-fix acts on: a severe finding, or a minor one of the
 * strict kinds (lib/queue/autoFix.ts). A check that errors is counted apart.
 * Each case is one Claude call (two for a clip on the new checks when its
 * frame's lettering marks are not known yet); 3 run at a time.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { segments } from '../lib/db/schema';
import { localPath } from '../lib/storage';
import type { ClipQc, FrameQc, QcMark } from '../lib/social/clipQcTypes';

const DIR = path.join(process.cwd(), 'docs', 'qc-eval');
const CASES_FILE = path.join(DIR, 'cases.json');

interface Case {
  id: string;
  stage: 'frame' | 'clip';
  runId: string;
  segmentId: string;
  shot: number;
  frameUrl: string;
  endFrameUrl: string | null;
  videoUrl?: string;
  label: 'bad' | 'ok';
  why: string;
  source: string;
}

const ACCEPTED_RUNS = ['d0094b1d', 'cc8052dc', 'cc5269cc'];
/** frame_history reasons that name a design defect the user had fixed. */
const BAD_REASONS = [
  'redraw: denim shorts, no tattoos',
  'redraw: jersey length, C patch, sleeve numbers',
  'redraw with our talent',
  'hands outside the jersey (no pockets)',
  'sleeve numbers on the upper arms',
  'redraw: 34 under the script',
];
const PER_REASON = 4;
const RAYS = '9f7f78a6';
/** scripts/check-qc-calibration.ts, the takes that exist as files. */
const RAYS_TAKES: { shot: number; file: string; accepted: boolean; why: string }[] = [
  { shot: 1, file: '7ae4db546364a2f888c2e708', accepted: true, why: 'back drops in, turns to the front' },
  { shot: 2, file: '720d2a999960eeb5366973d9', accepted: true, why: 'seconds 1.6–2.7 of the vendor clip' },
  { shot: 2, file: '0dc5cd3dab87e08c3b3a9690', accepted: false, why: 'squeezed 3×: far too fast' },
  { shot: 2, file: '9c53021082a2288da2080525', accepted: false, why: 'hardly moves' },
  { shot: 3, file: '8f7baa9a2ff1b578b9cb5664', accepted: true, why: 'pull-back, then hold' },
  { shot: 3, file: 'b25920026ffa5bc508962060', accepted: false, why: 'keeps moving after the pull-back' },
  { shot: 4, file: '3ab700409806d3ba5b787b9b', accepted: true, why: 'turn stitched to a still stretch' },
  { shot: 4, file: '5c86829f2c336251776043a7', accepted: false, why: 'wobbles back and jumps to another background' },
  { shot: 5, file: 'da396efb9ea56a33c839ce9e', accepted: true, why: 'Grok take with the drift shifted back' },
];

const STRICT_CLIP = new Set(['motion_mismatch', 'camera_mismatch', 'ending_wrong', 'frame_jump', 'extra_hands', 'hand_deformed', 'face_changed', 'object_appeared']);
const STRICT_FRAME = new Set(['wrong_side', 'character_wrong', 'proportions', 'material_wrong']);
const isRed = (issues: { severity: string; kind: string }[], strict: Set<string>) =>
  issues.some((i) => i.severity === 'severe') || issues.some((i) => strict.has(i.kind));

const exists = (url: string | null | undefined) => Boolean(url && localPath(url) && existsSync(localPath(url)!));

async function runIdOf(prefix: string): Promise<string | null> {
  return (await pool.query('select id from runs where id::text like $1', [prefix + '%'])).rows[0]?.id ?? null;
}

async function build(): Promise<Case[]> {
  const cases: Case[] = [];
  const seen = new Set<string>();
  const add = (c: Case) => {
    if (seen.has(c.id)) return;
    seen.add(c.id);
    cases.push(c);
  };
  // Frames redrawn for a stated defect, and the frame kept after it (runs that were exported).
  for (const reason of BAD_REASONS) {
    const rows = (
      await pool.query(
        `select s.id seg, s.run_id run, s.index, s.frame_url cur, s.end_frame_url cur_end, h->>'frameUrl' f, h->>'endFrameUrl' e
           from segments s, jsonb_array_elements(coalesce(s.frame_history,'[]')) h
          where h->>'replacedBy' = $1
            and exists (select 1 from jobs j where j.run_id = s.run_id and j.kind = 'render_export' and j.status = 'done')
          order by s.run_id, s.index`,
        [reason],
      )
    ).rows;
    let n = 0;
    for (const r of rows) {
      if (n >= PER_REASON || !exists(r.f)) continue;
      n++;
      add({ id: `frame-bad:${r.f}`, stage: 'frame', runId: r.run, segmentId: r.seg, shot: r.index + 1, frameUrl: r.f, endFrameUrl: exists(r.e) ? r.e : null, label: 'bad', why: reason, source: 'frame_history.replacedBy' });
      if (exists(r.cur) && r.cur !== r.f) {
        add({ id: `frame-ok:${r.cur}`, stage: 'frame', runId: r.run, segmentId: r.seg, shot: r.index + 1, frameUrl: r.cur, endFrameUrl: exists(r.cur_end) ? r.cur_end : null, label: 'ok', why: `kept after "${reason}" (exported)`, source: 'current frame of an exported run' });
      }
    }
  }
  // Runs the user accepted: every frame and clip.
  for (const pre of ACCEPTED_RUNS) {
    const runId = await runIdOf(pre);
    if (!runId) continue;
    const segs = await db.select().from(segments).where(eq(segments.runId, runId));
    for (const s of segs.sort((a, b) => a.index - b.index)) {
      if (exists(s.frameUrl)) add({ id: `frame-ok:${s.frameUrl}`, stage: 'frame', runId, segmentId: s.id, shot: s.index + 1, frameUrl: s.frameUrl!, endFrameUrl: exists(s.endFrameUrl) ? s.endFrameUrl : null, label: 'ok', why: `accepted run ${pre}`, source: 'accepted run' });
      if (exists(s.videoUrl) && exists(s.frameUrl)) add({ id: `clip-ok:${s.videoUrl}`, stage: 'clip', runId, segmentId: s.id, shot: s.index + 1, frameUrl: s.frameUrl!, endFrameUrl: exists(s.endFrameUrl) ? s.endFrameUrl : null, videoUrl: s.videoUrl!, label: 'ok', why: `accepted run ${pre}`, source: 'accepted run' });
    }
  }
  // The Rays takes the user judged.
  const rays = await runIdOf(RAYS);
  if (rays) {
    for (const t of RAYS_TAKES) {
      const [s] = await db.select().from(segments).where(and(eq(segments.runId, rays), eq(segments.index, t.shot - 1)));
      const url = `/generated/${t.file}.mp4`;
      if (!s || !exists(url) || !exists(s.frameUrl)) continue;
      add({ id: `clip-${t.accepted ? 'ok' : 'bad'}:${url}`, stage: 'clip', runId: rays, segmentId: s.id, shot: t.shot, frameUrl: s.frameUrl!, endFrameUrl: exists(s.endFrameUrl) ? s.endFrameUrl : null, videoUrl: url, label: t.accepted ? 'ok' : 'bad', why: t.why, source: 'judged by the user (check-qc-calibration)' });
    }
  }
  return cases;
}

type Qc = typeof import('../lib/social/clipQc');

/** The frame check of one frame of a shot, as the run itself would call it. */
async function frameCheck(qc: Qc, seg: typeof segments.$inferSelect, frameUrl: string, endFrameUrl: string | null): Promise<FrameQc | null> {
  if (seg.sceneUrl) {
    return qc.checkFrames({
      shot: { runId: seg.runId, index: seg.index },
      frameUrl,
      endFrameUrl,
      sceneUrl: seg.sceneUrl,
      sceneEndUrl: seg.sceneEndUrl,
      photos: seg.refUrls ?? [],
      instruction: seg.frameSubject || seg.framePrompt,
      endInstruction: seg.endFramePrompt,
      motion: seg.animationSubject || seg.animationPrompt,
      talentUrl: await qc.talentFor(seg),
    });
  }
  if (seg.fitToShot) return qc.checkShotFrames(seg, { frameUrl, endFrameUrl });
  return null;
}

interface Result {
  id: string;
  stage: string;
  label: string;
  why: string;
  red: boolean | null;
  verdict: string | null;
  error: string | null;
  issues: string[];
  ms: number;
}

async function pool3<T>(items: T[], work: (t: T, i: number) => Promise<void>, n = 3) {
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        await work(items[i], i);
      }
    }),
  );
}

async function main() {
  const args = process.argv.slice(2);
  await mkdir(DIR, { recursive: true });
  if (args.includes('--build') || !existsSync(CASES_FILE)) {
    const cases = await build();
    await writeFile(CASES_FILE, JSON.stringify(cases, null, 1));
    const count = (st: string, l: string) => cases.filter((c) => c.stage === st && c.label === l).length;
    console.log(`cases: frame bad ${count('frame', 'bad')}, frame ok ${count('frame', 'ok')}, clip bad ${count('clip', 'bad')}, clip ok ${count('clip', 'ok')} → ${CASES_FILE}`);
    if (!args.some((a) => a.startsWith('--variant'))) return;
  }
  const variant = (args.find((a) => a.startsWith('--variant='))?.split('=')[1] ?? 'new') as 'new' | 'old';
  const only = args.find((a) => a.startsWith('--only='))?.split('=')[1];
  const limit = Number(args.find((a) => a.startsWith('--limit='))?.split('=')[1] ?? 0);
  // The model the checks use: a value set here wins over the Settings page (lib/settings/general.ts).
  process.env.CLAUDE_MODEL = variant === 'old' ? 'claude-opus-5' : 'claude-opus-5-5';
  delete process.env.QC_MODEL;
  const qc: Qc = variant === 'old' ? ((await import('../lib/social/clipQcOld')) as unknown as Qc) : await import('../lib/social/clipQc');

  let cases: Case[] = JSON.parse(await readFile(CASES_FILE, 'utf8'));
  const picked = args.find((a) => a.startsWith('--cases='))?.split('=')[1].split(',').map(Number);
  if (picked) cases = picked.map((i) => cases[i]).filter(Boolean);
  if (only) cases = cases.filter((c) => c.stage === only);
  if (limit) cases = cases.slice(0, limit);
  console.log(`variant ${variant} (${process.env.CLAUDE_MODEL}): ${cases.length} cases`);

  // New clip checks crop the lettering the frame check found: the marks of each shot's current frame.
  const marks = new Map<string, QcMark[]>();
  const results: Result[] = [];
  const segOf = async (id: string) => (await db.select().from(segments).where(eq(segments.id, id)))[0];

  await pool3(cases.filter((c) => c.stage === 'frame'), async (c) => {
    const t = Date.now();
    const seg = await segOf(c.segmentId);
    const out = seg ? await frameCheck(qc, seg, c.frameUrl, c.endFrameUrl).catch((e) => ({ verdict: 'warn', issues: [], error: String(e), checkedAt: '' }) as FrameQc) : null;
    if (out && seg && c.frameUrl === seg.frameUrl && out.marks) marks.set(seg.id, out.marks);
    results.push(resultOf(c, out, STRICT_FRAME, Date.now() - t));
    log(results.at(-1)!, results.length, cases.length);
  });
  await pool3(cases.filter((c) => c.stage === 'clip'), async (c) => {
    const t = Date.now();
    const seg = await segOf(c.segmentId);
    if (!seg) return;
    let m: QcMark[] | undefined;
    if (variant === 'new') {
      if (!marks.has(seg.id)) {
        const f = await frameCheck(qc, seg, seg.frameUrl!, seg.endFrameUrl).catch(() => null);
        marks.set(seg.id, f?.marks ?? []);
      }
      m = marks.get(seg.id);
    }
    const out = await qc
      .checkClip({
        shot: { runId: seg.runId, index: seg.index },
        clipUrl: c.videoUrl!,
        startS: seg.startS,
        endS: seg.endS,
        frameUrl: seg.frameUrl!,
        endFrameUrl: seg.endFrameUrl,
        photos: seg.refUrls ?? [],
        motion: seg.animationSubject || seg.animationPrompt || '',
        cameraFixed: Boolean(seg.cameraFixed),
        person: seg.shotType === 'character',
        referenceUrl: await qc.qcReferenceFor(seg.runId).catch(() => null),
        ...(variant === 'new' ? { marks: m } : {}),
      } as Parameters<Qc['checkClip']>[0])
      .catch((e) => ({ verdict: 'warn', issues: [], error: String(e), checkedAt: '' }) as ClipQc);
    results.push(resultOf(c, out, STRICT_CLIP, Date.now() - t));
    log(results.at(-1)!, results.length, cases.length);
  });

  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  await writeFile(path.join(DIR, `results-${variant}-${stamp}.json`), JSON.stringify(results, null, 1));
  summary(variant, results);
  await pool.end();
}

function resultOf(c: Case, out: FrameQc | ClipQc | null, strict: Set<string>, ms: number): Result {
  if (!out) return { id: c.id, stage: c.stage, label: c.label, why: c.why, red: null, verdict: null, error: 'no frame check for this shot', issues: [], ms };
  return {
    id: c.id,
    stage: c.stage,
    label: c.label,
    why: c.why,
    red: out.error ? null : isRed(out.issues, strict),
    verdict: out.verdict,
    error: out.error ?? null,
    issues: out.issues.map((i) => `${i.severity}:${i.kind}: ${i.note}`),
    ms,
  };
}

function log(r: Result, n: number, total: number) {
  const right = r.red == null ? 'ERR ' : r.red === (r.label === 'bad') ? 'ok  ' : 'MISS';
  console.log(`[${n}/${total}] ${right} ${r.stage} ${r.label.padEnd(3)} → ${r.red == null ? 'error' : r.red ? 'red' : 'not red'} · ${r.why.slice(0, 60)}${r.error ? ' · ' + r.error.slice(0, 80) : ''}`);
}

function summary(variant: string, results: Result[]) {
  console.log(`\n=== ${variant} ===`);
  for (const stage of ['frame', 'clip']) {
    const of = results.filter((r) => r.stage === stage);
    const bad = of.filter((r) => r.label === 'bad' && r.red != null);
    const ok = of.filter((r) => r.label === 'ok' && r.red != null);
    const errs = of.filter((r) => r.red == null).length;
    console.log(`${stage}: caught ${bad.filter((r) => r.red).length}/${bad.length} bad · false alarms ${ok.filter((r) => r.red).length}/${ok.length} ok · errors ${errs}`);
  }
  const reasons = [...new Set(results.filter((r) => r.label === 'bad').map((r) => r.why))];
  for (const w of reasons) {
    const of = results.filter((r) => r.label === 'bad' && r.why === w && r.red != null);
    console.log(`  ${of.filter((r) => r.red).length}/${of.length}  ${w}`);
  }
}

main().catch(async (e) => {
  console.error(e);
  await pool.end().catch(() => {});
  process.exit(1);
});
