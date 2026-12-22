import { NextResponse } from 'next/server';
import { allHealth } from '@/lib/accounts/health';
import {
  DEFAULT_PACE,
  DEFAULT_WARMUP,
  PACE_NAMES,
  PACED_KINDS,
  paceFor,
  paceSettings,
  paceUsage,
  savePace,
  saveWarmup,
  warmupSettings,
  type PacedKind,
} from '@/lib/accounts/pacing';
import { prioritySettings, savePriority } from '@/lib/accounts/priority';
import { AT_ONCE, AT_ONCE_KEYS, atOnceSource, saveAtOnce, type AtOnceKey } from '@/lib/accounts/atOnce';

/**
 * Pacing, warm-up and account order (Accounts page).
 *
 *   GET    { kinds: [{ kind, name, pace, defaults, warmup, warmupDefault, priority }],
 *            usage: { accountId: { hour, day, nextAt, warmup: {day, factor} | null, limits } } }
 *   POST   { kind, gapS?, perHour?, perDay?, warmup? }   save a kind's pace (0 = no limit) and/or warm-up on/off
 *   POST   { atOnce: { flowSlots?, runVideos?, workerJobs?, workerRuns?, apiClips?, apiImages? } }   jobs at the same time (null = back to .env.local)
 *   PATCH  { kind, mode?, order? }                      the order accounts are tried: 'auto' | 'manual', and the
 *                                                        whole manual order (account ids) — always all of it
 */

function state() {
  const settings = paceSettings();
  const warm = warmupSettings();
  const prio = prioritySettings();
  const usage: Record<string, ReturnType<typeof paceUsage>> = {};
  for (const [id, h] of Object.entries(allHealth())) {
    if (paceFor(id)) usage[id] = paceUsage(id, h.starts ?? []);
  }
  return {
    kinds: PACED_KINDS.map((kind) => ({
      kind,
      name: PACE_NAMES[kind],
      pace: settings[kind],
      defaults: DEFAULT_PACE[kind],
      warmup: warm[kind],
      warmupDefault: DEFAULT_WARMUP[kind],
      priority: prio[kind],
    })),
    usage,
    atOnce: AT_ONCE_KEYS.map((key) => ({ key, ...AT_ONCE[key], ...atOnceSource(key) })),
  };
}

const bad = (error: string) => NextResponse.json({ error }, { status: 400 });

export async function GET() {
  return NextResponse.json(state());
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  if (body?.atOnce && typeof body.atOnce === 'object') {
    const values: Partial<Record<AtOnceKey, number | null>> = {};
    for (const key of AT_ONCE_KEYS) if (key in body.atOnce) values[key] = body.atOnce[key] === null ? null : Number(body.atOnce[key]);
    try {
      saveAtOnce(values);
    } catch (err) {
      return bad(err instanceof Error ? err.message : String(err));
    }
    return NextResponse.json(state());
  }
  if (!PACED_KINDS.includes(body?.kind)) return bad('unknown kind');
  try {
    if (body.gapS !== undefined || body.perHour !== undefined || body.perDay !== undefined)
      savePace(body.kind as PacedKind, { gapS: body.gapS, perHour: body.perHour, perDay: body.perDay });
    if (typeof body.warmup === 'boolean') saveWarmup(body.kind as PacedKind, body.warmup);
  } catch (err) {
    return bad(err instanceof Error ? err.message : String(err));
  }
  return NextResponse.json(state());
}

export async function PATCH(req: Request) {
  const body = await req.json().catch(() => ({}));
  if (!PACED_KINDS.includes(body?.kind)) return bad('unknown kind');
  if (body.mode !== undefined && body.mode !== 'auto' && body.mode !== 'manual') return bad('mode is auto or manual');
  if (body.order !== undefined && (!Array.isArray(body.order) || body.order.some((x: unknown) => typeof x !== 'string')))
    return bad('order is a list of account ids');
  try {
    savePriority(body.kind as PacedKind, { mode: body.mode, order: body.order });
  } catch (err) {
    return bad(err instanceof Error ? err.message : String(err));
  }
  return NextResponse.json(state());
}
