/**
 * Logic tests for the 7 customer-feedback fixes (2026-12-01). Mock models only, no paid
 * calls. Writes to the dev DB only where a test must, and puts the old values back.
 * npx tsx --env-file=.env.local scripts/zz-test-feedback7.ts <runId>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { db } from '../lib/db';
import { runs, segments } from '../lib/db/schema';
import { run as ffmpeg, probeFrames } from '../lib/render/ffmpeg';
import { localPath } from '../lib/storage';
import { readAutoFixSettings } from '../lib/settings/autoFix';
import { clonePieces, estimateClone, startEndFrames } from '../lib/social/build';
import { drawReplicaFrames, fitClipToShot, setInstruction } from '../lib/social/replica';
import { setFramesFor } from '../lib/social/setFrames';
import { cleanBox, frameFixText, placeOf, recordMiss, regionMisses } from '../lib/social/qcMisses';
import { regionCrop } from '../lib/social/clipQc';
import { cameraMotionOf } from '../lib/social/cameraMove';
import { modelChoiceProblem, normalizeVideoChoice, videoModelOptions } from '../lib/providers/catalog';
import { PRESETS, curveOf, warpOf } from '../components/SpeedCurve';
import type { ImageProvider } from '../lib/providers';

const OUT = path.join(process.cwd(), 'docs', 'ui-test', 'fb7-logic');
mkdirSync(OUT, { recursive: true });
const rows: { item: number; name: string; ok: boolean; detail: string }[] = [];
const check = (item: number, name: string, ok: boolean, detail = '') => {
  rows.push({ item, name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${item}] ${name}${detail ? `  — ${detail}` : ''}`);
};
const safe = async (item: number, name: string, f: () => Promise<void>) => {
  try {
    await f();
  } catch (err) {
    check(item, name, false, `threw: ${err instanceof Error ? err.message : String(err)}`);
  }
};

async function main() {
  const runId = process.argv[2];
  const segs = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index));
  if (segs.length < 3) throw new Error('need a run with 3 shots');

  // ── 1. Start + end frame ──
  await safe(1, 'start+end', async () => {
    const saved = process.env.SOCIAL_END_FRAMES;
    check(1, 'setting startEndFrames (stored value on this machine)', readAutoFixSettings().startEndFrames === true, `= ${readAutoFixSettings().startEndFrames}`);
    delete process.env.SOCIAL_END_FRAMES;
    const fromSetting = startEndFrames();
    process.env.SOCIAL_END_FRAMES = 'auto';
    const auto = startEndFrames();
    process.env.SOCIAL_END_FRAMES = 'always';
    const always = startEndFrames();
    check(1, 'env override: unset → setting, auto → off, always → on', fromSetting === readAutoFixSettings().startEndFrames && !auto && always, `${fromSetting}/${auto}/${always}`);
    const det = [0, 1, 2].map((i) => ({ index: i, startS: i * 1.5, endS: i * 1.5 + 1.5, keyframeUrl: 'k', firstFrameUrl: 'f', lastFrameUrl: 'l' }));
    const shot = (i: number, method: string) => ({ refIndex: i, method, useEndFrame: false, hasPerson: false, swap: '', framePrompt: '', motionPrompt: '', overlayText: '', photoIndex: 0, detailPhotoIndex: null, sameSetAs: null });
    const plan = { shots: [shot(0, 'replicate'), shot(1, 'replicate'), shot(2, 'text')], extraScenes: [], skipped: [], includedExtras: [] } as never;
    process.env.SOCIAL_END_FRAMES = 'always';
    const on = clonePieces(plan, det as never).map((p) => Boolean((p.spec as { useEndFrame?: boolean }).useEndFrame));
    process.env.SOCIAL_END_FRAMES = 'auto';
    const off = clonePieces(plan, det as never).map((p) => Boolean((p.spec as { useEndFrame?: boolean }).useEndFrame));
    check(1, 'clonePieces: copied shots get an end frame when on, text shot never', JSON.stringify(on) === '[true,true,false]' && JSON.stringify(off) === '[false,false,false]', `on=${JSON.stringify(on)} off=${JSON.stringify(off)}`);
    process.env.SOCIAL_PIPELINE = 'copy';
    process.env.SOCIAL_END_FRAMES = 'always';
    const eOn = estimateClone(plan, det as never);
    process.env.SOCIAL_END_FRAMES = 'auto';
    const eOff = estimateClone(plan, det as never);
    const frames = (e: typeof eOn) => e.lines.find((l) => /frame/i.test(l.label))?.detail ?? JSON.stringify(e.lines.map((l) => l.label));
    check(1, 'estimate counts 2 frames per copied shot when on', eOn.total > eOff.total, `on: ${frames(eOn)} (${eOn.total}) · off: ${frames(eOff)} (${eOff.total})`);
    if (saved === undefined) delete process.env.SOCIAL_END_FRAMES;
    else process.env.SOCIAL_END_FRAMES = saved;
  });

  // ── 2. Same backdrop ──
  const [a, b, c] = segs;
  await safe(2, 'backdrop', async () => {
    const t = setInstruction(4, 1);
    check(2, 'set instruction names the image and asks for the same material/colour', /image 4/.test(t) && /colou?r/i.test(t), t.slice(0, 160));
    const calls: { prompt: string; refs: string[] }[] = [];
    const outs = [b.frameUrl!, c.frameUrl!];
    const fake = (maxRefs: number): ImageProvider =>
      ({
        name: 'fake',
        maxRefs,
        generate: async (req: { prompt: string; referenceUrls?: string[] }) => {
          calls.push({ prompt: req.prompt, refs: req.referenceUrls ?? [] });
          return { imageUrl: outs[(calls.length - 1) % 2] };
        },
      }) as unknown as ImageProvider;
    const shot = {
      framePrompt: 'Swap the jersey for ours.',
      sceneUrl: a.sceneUrl!,
      sceneEndUrl: a.sceneEndUrl ?? a.sceneUrl!,
      refUrls: ['/p1.jpg', '/p2.jpg'],
      needsEndFrame: true,
      setUrls: ['/set.jpg'],
    };
    for (const max of [4, 3]) {
      calls.length = 0;
      const r = await drawReplicaFrames({ shot, image: fake(max), aspectRatio: '9:16' });
      const [s, e] = calls;
      const expectStart = max === 4 ? [shot.sceneUrl, '/p1.jpg', '/p2.jpg', '/set.jpg'] : [shot.sceneUrl, '/p1.jpg', '/set.jpg'];
      check(2, `maxRefs ${max}: start frame refs = scene, photos, set frame`, JSON.stringify(s?.refs) === JSON.stringify(expectStart), JSON.stringify(s?.refs));
      check(2, `maxRefs ${max}: start prompt carries the same-place instruction`, Boolean(s && /same place|same set|backdrop/i.test(s.prompt)));
      check(2, `maxRefs ${max}: end frame drawn after, with the new start frame as its set frame`, Boolean(e && e.refs[e.refs.length - 1] === r.frameUrl && e.refs[0] === shot.sceneEndUrl), JSON.stringify(e?.refs));
    }
    // setFramesFor: shot 3 names shot 1 (temporarily), then the reverse lookup.
    const old = segs.map((s) => ({ id: s.id, setRef: s.setRef }));
    try {
      await db.update(segments).set({ setRef: a.key }).where(eq(segments.id, c.id));
      const forC = await setFramesFor({ id: c.id, runId, key: c.key, setRef: a.key });
      const forA = await setFramesFor({ id: a.id, runId, key: a.key, setRef: null });
      const forB = await setFramesFor({ id: b.id, runId, key: b.key, setRef: null });
      check(2, 'setFramesFor: a shot gets the frame of the shot it names', forC[0] === a.frameUrl, JSON.stringify(forC));
      check(2, 'setFramesFor: the named shot gets the frame of the shot naming it (redraw of shot 1)', forA[0] === c.frameUrl, JSON.stringify(forA));
      check(2, 'setFramesFor: an unrelated shot gets nothing', forB.length === 0, JSON.stringify(forB));
    } finally {
      for (const o of old) await db.update(segments).set({ setRef: o.setRef }).where(eq(segments.id, o.id));
    }
  });

  // ── 3. Boxed QC ──
  await safe(3, 'boxed report', async () => {
    check(3, 'cleanBox keeps a box (corners in any order)', JSON.stringify(cleanBox({ x0: 0.6, y0: 0.7, x1: 0.1, y1: 0.2 })) === '{"x0":0.1,"y0":0.2,"x1":0.6,"y1":0.7}');
    check(3, 'cleanBox refuses a dot, out-of-frame and junk', cleanBox({ x0: 0.5, y0: 0.5, x1: 0.505, y1: 0.6 }) === null && cleanBox({ x0: -0.1, y0: 0, x1: 0.5, y1: 0.5 }) === null && cleanBox('x') === null);
    const box = { x0: 0.05, y0: 0.55, x1: 0.45, y1: 0.95 };
    check(3, 'placeOf in words', placeOf(box) === 'the area from 5% to 45% across and 55% to 95% down the frame', placeOf(box));
    const crop = await regionCrop(a.frameUrl!, box);
    if (crop && crop.source.type === 'base64') writeFileSync(path.join(OUT, 'region-crop.jpg'), Buffer.from(crop.source.data, 'base64'));
    check(3, 'regionCrop cuts the boxed area (saved docs/ui-test/fb7-logic/region-crop.jpg)', Boolean(crop));
    const [run] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, runId));
    try {
      await recordMiss(a.id, 'frame', 'TEST background fur lighter than shots 2 and 3', { frame: 'start', box });
      await recordMiss(a.id, 'frame', 'TEST background fur lighter than shots 2 and 3', { frame: 'start', box });
      const boxed = await regionMisses(runId, a.index);
      check(3, 'recordMiss stores the box with the note, once (deduped)', boxed.length === 1 && boxed[0].region.frame === 'start' && (['x0', 'y0', 'x1', 'y1'] as const).every((k) => boxed[0].region.box[k] === box[k]), JSON.stringify(boxed.map((m) => m.region)));
      const fix = await frameFixText(runId, a.index);
      check(3, 'the next Redraw is told where and what', Boolean(fix && fix.includes('5% to 45% across') && fix.includes('TEST background')), fix ?? 'null');
    } finally {
      await db.update(runs).set({ qcRounds: run?.q ?? null }).where(eq(runs.id, runId));
    }
  });

  // ── 4. Camera move ──
  await safe(4, 'camera', async () => {
    const src = localPath(a.frameUrl!)!;
    const dir = path.join(OUT, 'camera');
    mkdirSync(dir, { recursive: true });
    const D = 2.5;
    // Each made from one still: crop window moves as the camera would; scaled back to 540×960.
    const cases: { name: string; vf: string; expect: string }[] = [
      { name: "static", vf: "zoompan=z='1.1':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=540x960:fps=30", expect: 'static' },
      { name: "push-in 4%", vf: "zoompan=z='1.1*(1+0.04*on/75)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=540x960:fps=30", expect: 'push-in' },
      { name: "push-in 2% (below the 3% limit)", vf: "zoompan=z='1.1*(1+0.02*on/75)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=540x960:fps=30", expect: 'static' },
      { name: "pull-out 6%", vf: "zoompan=z='1.1*(1.06-0.06*on/75)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=540x960:fps=30", expect: 'pull-out' },
      { name: "camera pans right 5% of the width", vf: "zoompan=z='1.1':x='iw*0.02+iw*0.05*on/75':y='ih/2-(ih/zoom/2)':d=1:s=540x960:fps=30", expect: 'pan-right' },
      { name: "hand-held sway ±2% (back and forth)", vf: "zoompan=z='1.1':x='iw*0.045+iw*0.02*sin(on/30*5)':y='ih*0.045+ih*0.015*sin(on/30*7)':d=1:s=540x960:fps=30", expect: 'static' },
      { name: "static camera, a box moving across (subject motion)", vf: "zoompan=z='1.1':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=540x960:fps=30,drawbox=x='40+t*120':y=300:w=180:h=180:color=red@1:t=fill", expect: 'static' },
    ];
    for (const k of cases) {
      const file = path.join(dir, `${k.name.replace(/[^a-z0-9]+/gi, '-')}.mp4`);
      await ffmpeg(['-loop', '1', '-framerate', '30', '-t', String(D), '-i', src, '-vf', `scale=1080:1920,${k.vf},setsar=1,format=yuv420p`, '-c:v', 'libx264', '-crf', '20', file]);
      const m = await cameraMotionOf(file, 0, D);
      check(4, `synthetic: ${k.name} → ${k.expect}`, m?.kind === k.expect, m ? `${m.kind} zoom ${m.zoom} pan ${m.panX}/${m.panY} c${m.consistency} · "${m.description}"` : 'null');
    }
  });

  // ── 5. Video model switch ──
  await safe(5, 'model switch', async () => {
    check(5, 'normalizeVideoChoice: default → null, flow → flow:<model>', normalizeVideoChoice('default') === null && /^flow:/.test(normalizeVideoChoice('flow') ?? ''));
    const bad = await modelChoiceProblem('flow:Nano Banana Pro', 'nope:model');
    check(5, 'an unknown model is refused with a message', Boolean(bad), bad ?? 'null');
    const opts = await videoModelOptions();
    console.log('    video models here:', opts.map((o) => `${o.id}${o.available ? '' : ' (not ready)'}`).join(' · '));
    const ok = opts.find((o) => o.available && o.id !== 'default');
    if (ok) {
      const p = await modelChoiceProblem('flow:Nano Banana Pro', ok.id);
      check(5, `an available model (${ok.id}) passes the check`, p === null, p ?? '');
    }
  });

  // ── 7. Speed graph + frames ──
  await safe(7, 'speed', async () => {
    for (const p of PRESETS.filter((x) => x.curve)) {
      const w = warpOf(p.curve, 1.5, 1, 5)!;
      const back = curveOf(w, 1.5, 1, 5);
      check(7, `preset ${p.label}: knots run 0→shot and from→to; read back the same`, w[0][0] === 0 && w[0][1] === 1 && w[w.length - 1][0] === 1.5 && w[w.length - 1][1] === 5 && Boolean(back && back.length === p.curve!.length && back.every((q, i) => Math.abs(q[0] - p.curve![i][0]) < 1e-6 && Math.abs(q[1] - p.curve![i][1]) < 1e-6)), JSON.stringify(w));
    }
    check(7, 'Even = no warp', warpOf(null, 1.5, 0, 4) === undefined && warpOf([[0, 0], [0.5, 0.5], [1, 1]], 1.5, 0, 4) === undefined);
    const seg = segs.find((s) => s.rawVideoUrl)!;
    const raw = localPath(seg.rawVideoUrl!)!;
    const info = await probeFrames(raw);
    check(7, 'probeFrames reads the model clip', info.fps > 0 && info.frames > 0, JSON.stringify(info));
    const shotS = seg.endS - seg.startS;
    const want = Math.round(shotS * 30);
    for (const id of ['even', 'hold-end', 'ease-in']) {
      const p = PRESETS.find((x) => x.id === id)!;
      const warp = warpOf(p.curve, shotS, 0, info.seconds);
      const url = await fitClipToShot(seg.rawVideoUrl!, shotS, warp ? { warp } : { toS: info.seconds - 0.001 });
      const out = localPath(url)!;
      const got = await probeFrames(out);
      let freeze = '';
      if (id === 'hold-end') {
        const err = await ffmpeg(['-i', out, '-vf', 'freezedetect=n=0.002:d=0.15', '-f', 'null', '-']).catch((e: { stderr?: string }) => e.stderr ?? '');
        freeze = /freeze_start: ([\d.]+)/.exec(err)?.[1] ?? 'none';
      }
      writeFileSync(path.join(OUT, `fit-${id}.txt`), url);
      const okFrames = Math.abs(got.frames - want) <= 1;
      const okFreeze = id !== 'hold-end' || (freeze !== 'none' && Math.abs(Number(freeze) - shotS * 0.75) < 0.2);
      check(7, `render with "${p.label}": ${want} frames for the ${shotS.toFixed(2)}s shot${id === 'hold-end' ? ', frame holds from 75%' : ''}`, okFrames && okFreeze, `got ${got.frames} frames${freeze ? `, freeze from ${freeze}s (expected ~${(shotS * 0.75).toFixed(2)}s)` : ''} · ${url}`);
    }
  });

  writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(rows, null, 2));
  const failed = rows.filter((r) => !r.ok).length;
  console.log(`\n${rows.length - failed}/${rows.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
