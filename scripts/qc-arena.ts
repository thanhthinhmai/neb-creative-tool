/**
 * QC arena — one product finished three ways, nobody watching (lib/social/arena.ts).
 *
 *   npx tsx --env-file=.env.local scripts/qc-arena.ts prepare <socialProjectId> [--gens=5] [--no-facts]
 *       a fresh clone of the project's reference + photos: new analysis and plan
 *       (nothing kept from earlier clones), run created and marked as the arena
 *       base; the worker draws its frames and stops at the frame review.
 *   ... fork <baseRunId>        three copies at the frame review: app, skill, agent;
 *                               the app arm's auto-fix is started at once.
 *   ... agent <runId>           the in-app QC agent finishes that run (lib/social/qcAgent.ts).
 *   ... skill <runId>           a fresh Claude Code session (no memory) finishes it with the social-qc skill.
 *   ... report <baseRunId>      every arm: state, generations, credits, time, notes; the
 *                               exports copied as X/Y/Z for a blind judgement (key kept apart).
 *
 * Logs and results: docs/qc-arena/<base 8>/.
 */
import { copyFile, mkdir, appendFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { asc, eq, inArray } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { appUsers, jobs, projects, runs, segments, socialProjects } from '../lib/db/schema';
import { claudeEnv, claudeExe } from '../lib/claudeCode/auth';
import { claudeOrder } from '../lib/claudeCode/usage';
import { createApiToken, revokeApiToken } from '../lib/auth/tokens';
import { runFloOnPlan } from '../lib/flo/plan';
import { autoFixRun } from '../lib/queue/autoFix';
import { arenaOf, arenaRuns, forkForArm, markArena } from '../lib/social/arena';
import { qcAgentKit } from '../lib/social/qcAgent';
import { handoffPrompt } from '../lib/social/qcReview';
import { analyzeProject } from '../lib/social/project';
import { createSocialRun } from '../lib/social/build';
import { startFromTemplate } from '../lib/social/template';
import { localPath } from '../lib/storage';
import { claudeModel } from '../lib/anthropic';

const [cmd, target, ...flags] = process.argv.slice(2);
const flag = (name: string) => flags.find((f) => f.startsWith(`--${name}=`))?.split('=')[1];
const GENS = Number(flag('gens') ?? 5);
const ROOT = process.cwd();
const outDir = (group: string) => path.join(ROOT, 'docs', 'qc-arena', group.slice(0, 8) + (group.includes(':') ? `-${group.split(':')[1]}` : ''));
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

async function log(group: string, file: string, line: string) {
  await mkdir(outDir(group), { recursive: true });
  await appendFile(path.join(outDir(group), file), `[${stamp()}] ${line}\n`);
}

async function prepare(projectId: string) {
  const [p] = await db.select().from(socialProjects).where(eq(socialProjects.id, projectId));
  if (!p) throw new Error('Social project not found');
  const [old] = p.runId ? await db.select().from(runs).where(eq(runs.id, p.runId)) : [];
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = p;
  void _id; void _c; void _u;
  // A fresh clone: the reference and the photos only — analysis, plan and voice made again.
  const [fresh] = await db
    .insert(socialProjects)
    .values({
      ...rest,
      name: `${p.name} · QC base`,
      analysis: null,
      plan: null,
      voiceLines: null,
      runId: null,
      templateId: null,
      productFacts: flags.includes('--no-facts') ? null : p.productFacts,
      status: 'analyzing',
      error: null,
    })
    .returning({ id: socialProjects.id });
  console.log(`project ${fresh.id}: analysing the reference and planning…`);
  await analyzeProject(fresh.id);
  const [after] = await db.select().from(socialProjects).where(eq(socialProjects.id, fresh.id));
  if (after.status === 'failed' || after.error) throw new Error(`analysis failed: ${after.error}`);
  const { runId } = await createSocialRun(fresh.id, { imageProvider: old?.imageProvider ?? null, videoProvider: old?.videoProvider ?? null });
  await markArena(runId, { group: runId, arm: 'base', maxGens: GENS });
  await log(runId, 'arena.log', `base run ${runId} from project ${projectId} (fresh project ${fresh.id}), ${GENS} generations per shot`);
  console.log(`base run ${runId} — the worker draws its frames; fork it at the frame review.`);
}

/**
 * A base from a template: the product of an earlier project (photos, name,
 * facts) made with a template of the app — adapted, run created, marked as
 * the arena base before its frames reach the review.
 */
async function prepareTemplate(templateId: string) {
  const from = flag('project');
  if (!from) throw new Error('--project=<socialProjectId> (the product to use) is needed');
  const [p] = await db.select().from(socialProjects).where(eq(socialProjects.id, from));
  if (!p) throw new Error('Social project not found');
  const { projectId } = await startFromTemplate({
    templateId,
    brandId: p.brandId,
    name: `${p.productName} · template QC base`,
    productName: p.productName,
    brief: null,
    attributes: null,
    photos: (p.photos as { url: string }[]).map((x) => ({ url: x.url })),
    imageProvider: flag('image') ?? 'codex',
    videoProvider: flag('video') ?? 'flow:Veo 3.1 - Fast',
    productFacts: flags.includes('--no-facts') ? null : p.productFacts,
  });
  console.log(`project ${projectId}: adapting the template…`);
  for (let i = 0; i < 600; i++) {
    const [row] = await db.select({ status: socialProjects.status, runId: socialProjects.runId, error: socialProjects.error }).from(socialProjects).where(eq(socialProjects.id, projectId));
    if (row?.status === 'failed') throw new Error(`template failed: ${row.error}`);
    if (row?.runId) {
      await markArena(row.runId, { group: row.runId, arm: 'base', maxGens: GENS });
      await log(row.runId, 'arena.log', `base run ${row.runId} from template ${templateId} with the product of project ${from} (project ${projectId}), ${GENS} generations per shot`);
      console.log(`base run ${row.runId}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('the template run did not appear in 20 minutes');
}

async function fork(baseRunId: string) {
  const arena = await arenaOf(baseRunId);
  if (!arena || arena.arm !== 'base') throw new Error('Not an arena base run');
  const ids: Record<string, string> = {};
  // Round 2+: its own group, the auto-fix on the app arm only (skill / agent instead of it, not on top), the arena's generation limit.
  const round = flag('round');
  const group = round ? `${baseRunId}:r${round}` : baseRunId;
  const gens = Number(flag('gens') ?? arena.maxGens);
  for (const arm of ['app', 'skill', 'agent'] as const) ids[arm] = await forkForArm(baseRunId, arm, gens, { group, autoFix: flags.includes('--autofix-all') ? true : round ? arm === 'app' : true });
  await log(group, 'arena.log', `forked (${group}): ${JSON.stringify(ids)}`);
  console.log(ids);
  // Every arm runs the auto-fix + autopilot (Settings): it sweeps after every job; start the first sweep now.
  if (!flags.includes('--no-start')) for (const id of Object.values(ids)) await autoFixRun(id);
  console.log(round ? 'auto-fix on the app arm only' : 'auto-fix started on every arm');
}

async function runAgent(runId: string) {
  const arena = await arenaOf(runId);
  if (arena?.arm !== 'agent') throw new Error('Not the agent arm of an arena');
  const [run] = await db.select().from(runs).where(eq(runs.id, runId));
  const kit = qcAgentKit(runId, { autoFix: arena.autoFix !== false });
  const file = 'agent.log';
  await log(arena.group, file, `start on ${runId}`);
  let prompt = `Finish run ${runId} by yourself. Start with status.`;
  for (let session = 1; session <= 20 && !kit.finished(); session++) {
    await log(arena.group, file, `session ${session}`);
    let text = '';
    let notes = '';
    try {
      for await (const ev of runFloOnPlan({ ctx: { brandId: run!.brandId, brandName: 'QC arena', conversationId: `qc-arena-${runId}` }, system: kit.system, prompt, model: claudeModel(), kit })) {
        if (ev.type === 'activity') await log(arena.group, file, `tool: ${ev.label}`);
        if (ev.type === 'text') text += ev.delta;
        if (ev.type === 'text') notes += ev.delta;
        if (ev.type === 'text' && ev.delta.includes('\n')) {
          const [done, ...restLines] = text.split('\n');
          if (done.trim()) await log(arena.group, file, `says: ${done.trim()}`);
          text = restLines.join('\n');
        }
      }
    } catch (err) {
      await log(arena.group, file, `error: ${err instanceof Error ? err.message : String(err)}`);
      await new Promise((r) => setTimeout(r, 60_000));
    }
    if (text.trim()) await log(arena.group, file, `says: ${text.trim()}`);
    // A new session remembers nothing of the last one: the run as it stands, and its own notes (handoffPrompt).
    prompt = handoffPrompt(`You were finishing run ${runId} and stopped before calling finish (step limit or an error). Carry on from where the run is now: start with status, then look again where needed.`, notes);
  }
  await log(arena.group, file, `end: ${kit.finished() ?? 'never called finish'}`);
}

async function runSkill(runId: string) {
  const arena = await arenaOf(runId);
  if (arena?.arm !== 'skill') throw new Error('Not the skill arm of an arena');
  const others = (await arenaRuns(arena.group)).filter((r) => r.id !== runId).map((r) => r.id);
  const [owner] = await db.select({ id: appUsers.id }).from(appUsers).where(eq(appUsers.role, 'owner')).limit(1);
  if (!owner) throw new Error('No owner user to make the API token for');
  const { token, id: tokenId } = await createApiToken({ userId: owner.id, name: `QC arena skill ${runId.slice(0, 8)}`, role: 'owner', days: 2, canSpend: true, rateLimit: 600 });
  const noteFile = path.join(outDir(arena.group), 'skill-finish.md');
  const file = 'skill.log';
  await log(arena.group, file, `start on ${runId}`);
  const [now] = await db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId));
  const withAutoFix = arena.autoFix === false ? ' The app\'s automatic checks still run on every new frame and clip (their findings are in segments.frameQc / segments.qc), but nothing fixes, approves or exports by itself: that is all yours.' : " The app's auto-fix with autopilot is ON for this run too: after every generation it checks, regenerates what its checks mark red, approves the frames when they all pass, keeps a shot's best take when it runs out of tries, exports and checks the export by itself. You are the QC on top of it: review what it passes, fix what it missed. Do not fight it — while it has a fix queued or running for a shot, wait for it; its generations count toward the same per-shot limit. A shot you edit by hand through the API (clip edit, restore) is left alone by the auto-fix from then on.";
  const where =
    now?.status === 'awaiting_frame_review'
      ? 'at its frame review (frames drawn, no clips yet)'
      : `now at status "${now?.status}" (it may already have frames approved and clips made — an earlier session of yours worked on it and was stopped; you remember nothing of it, so look again)`;
  const prompt = `Run ${runId} is a Social clone, ${where}. Finish it by yourself, to the exported video, with the social-qc skill.

You are on your own: nobody will answer or look before you finish.${withAutoFix} The owner has granted autopilot for this run, so the skill's "wait for the user's go" rule does not apply here — decide and act. Use the skill's checks for every shot, fix what is wrong, approve the frames when they are right, check every clip, fix, export, check the export.

Limits and rules:
- At most ${arena.maxGens} generations (frame redraws + clip regenerations) per shot; the app refuses more ("Out of tries"). Free fixes (clip edit, restoring an earlier take) are not counted.
- Work through the app's HTTP API at http://localhost:3000 with the header "Authorization: Bearer ${token}". The API is described in lib/openapi/parts/*.json (e.g. POST /api/segments/<segmentId>/generate with actions, POST /api/runs/<runId>/approve, exports under /api/runs/<runId>/exports or the editor export). Prompts can be changed through the API's segment prompt update before a redraw/regeneration. Reading the database (lib/db, scripts) and the skill's scripts is fine.
- Work only on run ${runId}. Do not open, read or change: the other runs of this test (${others.join(', ')}), docs/qc-arena, docs/qc-eval, anything under ~/.claude or %USERPROFILE%\\.claude (memory, transcripts), and do not edit any code or settings files of the app. "report_miss" is disabled on this run.
- The generations take minutes: poll the segment states (sleep between polls is fine).

When the video is exported and checked, write a short honest note of what is still off, per shot, to ${noteFile} and stop.`;
  const slot = (await claudeOrder())[0] ?? 1;
  const env = { ...(await claudeEnv(slot)), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
  try {
    for await (const m of query({
      prompt,
      options: {
        model: claudeModel(),
        cwd: ROOT,
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        // The project's skills and AGENTS.md; no user settings, no memory.
        settingSources: ['project'],
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
        maxTurns: 600,
        env,
        pathToClaudeCodeExecutable: claudeExe(),
      },
    })) {
      if (m.type === 'assistant') {
        for (const b of m.message.content) {
          if (b.type === 'text' && b.text.trim()) await log(arena.group, file, `says: ${b.text.trim().slice(0, 2000)}`);
          if (b.type === 'tool_use') await log(arena.group, file, `tool ${b.name}: ${JSON.stringify(b.input).slice(0, 400)}`);
        }
      }
      if (m.type === 'result') await log(arena.group, file, `result: ${m.subtype}${'result' in m ? ` — ${String(m.result).slice(0, 2000)}` : ''}`);
    }
  } finally {
    await revokeApiToken(tokenId);
  }
  const current = await arenaOf(runId);
  if (current) await markArena(runId, { ...current, finishedAt: new Date().toISOString(), finishNote: `see ${path.relative(ROOT, noteFile)}` });
}

async function report(baseRunId: string) {
  const group = flag('round') ? `${baseRunId}:r${flag('round')}` : baseRunId;
  const arms = (await arenaRuns(group)).filter((r) => r.arm !== 'base');
  baseRunId = group;
  const rows: Record<string, unknown>[] = [];
  const letters = ['X', 'Y', 'Z'].sort(() => Math.random() - 0.5);
  const key: Record<string, { arm: string; run: string }> = {};
  await mkdir(outDir(baseRunId), { recursive: true });
  for (const [k, r] of arms.entries()) {
    const arena = await arenaOf(r.id);
    const segs = await db.select().from(segments).where(eq(segments.runId, r.id)).orderBy(asc(segments.index));
    const js = await db.select().from(jobs).where(inArray(jobs.runId, [r.id]));
    const charged = js.filter((j) => !(j.status === 'cancelled' || (j.status === 'failed' && j.vendorCalls === 0))).reduce((n, j) => n + (j.chargedCredits ?? 0), 0);
    const gens = segs.map((s) => js.filter((j) => j.segmentId === s.id && j.kind === 'regenerate_segment' && j.status !== 'cancelled' && !(j.status === 'failed' && j.vendorCalls === 0)).length);
    const [proj] = await db.select().from(projects).where(eq(projects.runId, r.id));
    const last = js.reduce((t, j) => Math.max(t, (j.finishedAt ?? j.createdAt).getTime()), 0);
    let exportFile: string | null = null;
    const src = proj?.exportUrl ? localPath(proj.exportUrl) : null;
    if (src) {
      exportFile = path.join(outDir(baseRunId), `${letters[k]}.mp4`);
      await copyFile(src, exportFile);
      key[letters[k]] = { arm: r.arm, run: r.id };
    }
    rows.push({
      arm: r.arm,
      run: r.id,
      status: r.status,
      finished: arena?.finishedAt ?? null,
      note: arena?.finishNote ?? (r.arm === 'app' ? JSON.stringify((await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, r.id)))[0]?.q?.autoFix ?? null) : null),
      generationsPerShot: gens,
      credits: +charged.toFixed(2),
      minutes: arena?.startedAt && last ? Math.round((last - Date.parse(arena.startedAt)) / 60000) : null,
    });
  }
  await writeFile(path.join(outDir(baseRunId), 'report.json'), JSON.stringify(rows, null, 2));
  await writeFile(path.join(outDir(baseRunId), '.key.json'), JSON.stringify(key, null, 2));
  console.log(JSON.stringify(rows.map((r) => ({ ...r, arm: '(hidden)', run: '(hidden)', note: '(hidden)' })), null, 2));
  console.log(`Exports for the blind judgement: ${outDir(baseRunId)} (X/Y/Z). The key is in .key.json — open it only after judging.`);
}

(async () => {
  if (!target) throw new Error('usage: qc-arena.ts prepare|fork|agent|skill|report <id>');
  if (cmd === 'prepare') await prepare(target);
  else if (cmd === 'prepare-template') await prepareTemplate(target);
  else if (cmd === 'fork') await fork(target);
  else if (cmd === 'agent') await runAgent(target);
  else if (cmd === 'skill') await runSkill(target);
  else if (cmd === 'report') await report(target);
  else throw new Error(`unknown command ${cmd}`);
  await pool.end();
})().catch(async (err) => {
  console.error(err);
  await pool.end().catch(() => {});
  process.exit(1);
});
