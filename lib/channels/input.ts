import { NextResponse } from 'next/server';
import { ChannelError, type VideoPatch } from './store';

/** Request bodies of /api/channels and /api/channel-videos, read and checked; errors as ChannelError(400). */

const UUID = /^[0-9a-f-]{36}$/i;

/** A count from the body: left out = undefined, null or "" = null (cleared), else a whole number ≥ 0. */
function count(body: Record<string, unknown>, key: 'views' | 'likes' | 'comments'): number | null | undefined {
  if (!(key in body)) return undefined;
  const v = body[key];
  if (v === null || v === '') return null;
  const x = typeof v === 'number' ? v : Number(String(v).replace(/[,\s]/g, ''));
  if (!Number.isFinite(x) || x < 0) throw new ChannelError(400, `${key[0].toUpperCase()}${key.slice(1)} must be a number (0 or more).`);
  return Math.round(x);
}

/** The video fields a person may set: run link, numbers, date, title. */
export function videoFields(body: Record<string, unknown>): VideoPatch {
  const out: VideoPatch = {};
  if ('runId' in body) {
    const r = body.runId;
    if (r === null || r === '') out.runId = null;
    else if (typeof r === 'string' && UUID.test(r)) out.runId = r;
    else throw new ChannelError(400, 'runId must be a video id (uuid) or null.');
  }
  for (const k of ['views', 'likes', 'comments'] as const) {
    const c = count(body, k);
    if (c !== undefined) out[k] = c;
  }
  if ('publishedAt' in body) {
    const p = body.publishedAt;
    if (p === null || p === '') out.publishedAt = null;
    else {
      const d = new Date(String(p));
      if (Number.isNaN(d.getTime())) throw new ChannelError(400, 'publishedAt must be a date (YYYY-MM-DD or ISO).');
      out.publishedAt = d;
    }
  }
  if ('title' in body) out.title = String(body.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return out;
}

export const cleanNote = (v: unknown) =>
  String(v ?? '')
    .trim()
    .slice(0, 500) || null;

export const cleanName = (v: unknown) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || null;

/** A ChannelError as its JSON answer; anything else is thrown on. */
export function errorResponse(err: unknown): NextResponse {
  if (err instanceof ChannelError) return NextResponse.json({ error: err.message }, { status: err.status });
  throw err;
}

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  const b = await req.json().catch(() => ({}));
  return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}
