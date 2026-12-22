import { and, eq } from 'drizzle-orm';
import { db } from '../db';
import { jobs, runs, segments } from '../db/schema';
import { currentPriceSheet } from '../domain/priceSheet';
import { estimateRegen } from '../domain/pricing';
import type { GenLength } from '../domain/types';
import type { AutoFixAttempt, ClipQc } from '../social/clipQcTypes';

/**
 * What each shot has cost so far and whether it keeps failing the same way.
 * Shot 6 of one clone took seven clips (~20 credits) and nothing on the page
 * said so; after the third spin of the same kind, regenerating again was the
 * wrong move and a different staging was the right one.
 */

export interface ShotCost {
  /** Clips made (the first generation and every regeneration), failed ones included. */
  clips: number;
  /** Frames redrawn on their own (redraw, zoom out) after the first. */
  frames: number;
  /** Of those, the ones the vendor failed or refused. */
  failed: number;
  /** Credits charged for it: regenerations as charged, the first generation estimated. */
  credits: number;
  /** The same problem three times or more, with what to do instead. */
  repeated: RepeatedFailure | null;
  /** The fixes the QC auto-fix queued for this shot, oldest first (lib/queue/autoFix.ts). */
  autoFix: (AutoFixAttempt & { status: string; credits: number; at: string; error: string | null })[];
}

export interface RepeatedFailure {
  signal: string;
  count: number;
  label: string;
  advice: string;
}

/** How many times the same problem may come back before the page says to stop regenerating. */
const REPEAT_LIMIT = 3;

const SIGNALS: { signal: string; label: string; test: (text: string, kind?: string) => boolean; advice: string }[] = [
  {
    signal: 'policy_people',
    label: 'Flow refused it as "prominent people"',
    test: (t) => /prominent people/i.test(t),
    advice:
      'Names are already removed before sending and one retry without capitalised words is automatic. Look for a person, team or brand named in the motion and describe it instead ("the name on the back"); if it keeps happening with none, try again later.',
  },
  {
    signal: 'policy',
    label: 'Flow refused the prompt',
    test: (t) => /policy|violat|not allowed/i.test(t) && !/prominent people/i.test(t),
    advice: 'Rewrite the motion: the same words will be refused again.',
  },
  {
    signal: 'spin',
    label: 'The product over-rotates (spins, goes edge-on)',
    test: (t) => /\bspin|edge-?on|full (turn|spin)|side profile|rotat\w* (far|past|fully)|turns? (too far|past)|over-?rotat/i.test(t),
    advice:
      'This is the model, not the words: a hanging jersey spun in 6 of 6 takes whatever the prompt said. Restage it — a hand turns the hanger half a turn front to back (start frame front, end frame back) — or make it with another video model.',
  },
  {
    signal: 'lettering',
    label: 'Lettering or numbers morph while it moves',
    test: (t, k) => k === 'product_changed' && /letter|garbl|gibberish|smear|reads|number|digit|font|name/i.test(t),
    advice: 'Give the clip an end frame that shows the lettering and ask for less and slower movement, or make it with another video model. Small lettering may be beyond this model: keep the best take.',
  },
  {
    signal: 'hands',
    label: 'Hands added or changed',
    test: (t, k) => /hand/i.test(k ?? '') || /\bhands? (appear|added|enters?)|extra hand|new hand/i.test(t),
    advice: 'Never write "hand-held" in the motion, and say where the hands are and stay; then make it again, or with another video model.',
  },
  {
    signal: 'fabric',
    label: 'Fabric melts or collapses',
    test: (t, k) => k === 'fabric_glitch' || /melt|collaps/i.test(t),
    advice: 'Ask for smaller, slower movement and give an end frame, or make it with another video model.',
  },
  {
    signal: 'camera',
    label: 'The camera does not move like the reference',
    test: (_t, k) => k === 'camera_mismatch',
    advice: 'Describe the camera move in plain words (or a locked camera where the reference holds still) and make it again, or with another video model.',
  },
  {
    signal: 'flow_failed',
    label: 'Flow keeps failing the clip',
    test: (t) => /generation failed/i.test(t) && !/policy|violat|prominent/i.test(t),
    advice: 'Try another video model for this shot, or a shorter, simpler motion.',
  },
];

/** The signals one result shows: a failed clip's severe issues, or a failed job's error. */
function signalsOf(result: { qc?: ClipQc | null; error?: string | null }): Set<string> {
  const found = new Set<string>();
  if (result.error) {
    for (const s of SIGNALS) if (s.test(result.error)) found.add(s.signal);
  }
  if (result.qc && result.qc.verdict === 'fail') {
    for (const issue of result.qc.issues.filter((i) => i.severity === 'severe')) {
      for (const s of SIGNALS) if (s.test(issue.note, issue.kind)) found.add(s.signal);
    }
  }
  return found;
}

/**
 * Problems another take of the same kind will not fix: the video model's own limits.
 * Refusals and Flow failures are left out — the auto-fix answers those with another model.
 */
const MODEL_LIMITS = new Set(['spin', 'lettering', 'hands', 'fabric', 'camera']);
/**
 * Model limits that a new take almost never fixes: small lettering and logos garbling, hands.
 * The shot stops after two takes with it, whatever repeatStop says (49ers Purdy, tests 7 and 8
 * on 2026-12-19: patch lettering wrong on every one of 3–4 takes of a shot).
 */
const STUBBORN = new Set(['lettering', 'hands']);
const STUBBORN_STOP = 2;

/**
 * The model-limit problem the most takes of this clip show (each take counted once), when
 * at least `limit` do — the auto-fix stops the shot there (Settings › repeatStop).
 */
export function repeatedClipProblem(seg: { qc?: ClipQc | null; videoHistory?: { qc?: ClipQc | null }[] | null }, limit: number): RepeatedFailure | null {
  if (limit <= 0) return null;
  const counts = new Map<string, number>();
  for (const qc of [seg.qc, ...(seg.videoHistory ?? []).map((h) => h.qc)]) {
    if (!qc) continue;
    for (const sig of signalsOf({ qc })) if (MODEL_LIMITS.has(sig)) counts.set(sig, (counts.get(sig) ?? 0) + 1);
  }
  const worst = [...counts.entries()].filter(([sig, n]) => n >= (STUBBORN.has(sig) ? Math.min(limit, STUBBORN_STOP) : limit)).sort((a, b) => b[1] - a[1])[0];
  const sig = worst ? SIGNALS.find((x) => x.signal === worst[0]) : null;
  return sig && worst ? { signal: sig.signal, count: worst[1], label: sig.label, advice: sig.advice } : null;
}

export async function shotCosts(runId: string): Promise<Record<string, ShotCost>> {
  // The run's own models: a gpt-image frame or a Flow clip costs what those bill.
  const [run] = await db.select({ imageProvider: runs.imageProvider, videoProvider: runs.videoProvider }).from(runs).where(eq(runs.id, runId));
  const prices = currentPriceSheet(run ?? {});
  const [segs, segJobs] = await Promise.all([
    db.select().from(segments).where(eq(segments.runId, runId)),
    db.select().from(jobs).where(and(eq(jobs.runId, runId), eq(jobs.kind, 'regenerate_segment'))),
  ]);
  const out: Record<string, ShotCost> = {};
  for (const seg of segs) {
    const mine = segJobs.filter((j) => j.segmentId === seg.id);
    // Charged unless it was refunded: cancelled or failed before any vendor call.
    const charged = mine.filter((j) => j.status === 'done' || j.status === 'queued' || j.status === 'running' || j.vendorCalls > 0);
    const regenCredits = charged.reduce((n, j) => n + (j.chargedCredits ?? 0), 0);
    // The first generation was paid by the run, not by a job of this shot.
    const firstMade = seg.attempts > mine.length || (mine.length === 0 && Boolean(seg.frameUrl));
    const first = firstMade
      ? estimateRegen('frame_and_video', seg.genLength as GenLength, prices, { copied: Boolean(seg.sceneUrl), needsEndFrame: seg.needsEndFrame })
      : 0;
    const failedJobs = mine.filter((j) => j.status === 'failed');

    const results: { qc?: ClipQc | null; error?: string | null }[] = [
      ...(seg.videoHistory ?? []).map((v) => ({ qc: v.qc })),
      ...(seg.videoUrl ? [{ qc: seg.qc }] : []),
      ...failedJobs.map((j) => ({ error: j.error })),
    ];
    const counts = new Map<string, number>();
    for (const r of results) for (const s of signalsOf(r)) counts.set(s, (counts.get(s) ?? 0) + 1);
    const worst = [...counts.entries()].filter(([, n]) => n >= REPEAT_LIMIT).sort((a, b) => b[1] - a[1])[0];
    const sig = worst ? SIGNALS.find((s) => s.signal === worst[0])! : null;

    out[seg.id] = {
      clips: mine.filter((j) => !j.payload?.frameOnly).length + (firstMade ? 1 : 0),
      frames: mine.filter((j) => j.payload?.frameOnly).length,
      failed: failedJobs.length,
      credits: +(regenCredits + first).toFixed(2),
      repeated: sig ? { signal: sig.signal, count: worst![1], label: sig.label, advice: sig.advice } : null,
      autoFix: mine
        .filter((j) => j.payload?.autoFix)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((j) => ({ ...(j.payload.autoFix as AutoFixAttempt), status: j.status, credits: j.chargedCredits ?? 0, at: j.createdAt.toISOString(), error: j.error })),
    };
  }
  return out;
}
