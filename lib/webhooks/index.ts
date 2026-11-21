import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { and, desc, eq, notInArray } from 'drizzle-orm';
import { db } from '../db';
import { webhookDeliveries, webhookEndpoints } from '../db/schema';
import { readJson, writeJson } from '../accounts/jsonFile';
import { isSealed, seal, unseal } from '../accounts/vault';
import { profileDir } from '../browser/chrome';
import { isLoopback } from '../shareLink';

/**
 * API webhooks (Settings › Webhooks): an address — an AI agent, a script, a
 * Zapier hook — told when work finishes, instead of polling the API.
 *
 * Each event is POSTed as JSON to every enabled endpoint subscribed to it,
 * signed with the endpoint's own secret:
 *   X-CT-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">
 *   X-CT-Event: run.ready
 *   X-CT-Delivery: <event id, the same on every retry>
 * A try that times out (10 s) or answers anything but 2xx is tried again
 * after 10 s, 60 s and 5 min. The worker / app never waits for it: emit()
 * returns at once (its promise only resolves after the first tries, for tests).
 *
 * Sent with the plain fetch — never through an account's proxy — and to any
 * address, LAN ones too: the receivers are the user's own.
 */

export const WEBHOOK_EVENTS = [
  { type: 'run.frames_ready', label: 'A video’s frames wait for review' },
  { type: 'run.clips_ready', label: 'A video’s clips are made (editor open)' },
  { type: 'run.ready', label: 'A video is exported (with its file)' },
  { type: 'run.failed', label: 'A video stops with an error' },
  { type: 'static.ready', label: 'A static ad clone is ready' },
  { type: 'static.failed', label: 'A static ad clone failed' },
  { type: 'batch.done', label: 'A video batch has made all its runs' },
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number]['type'] | 'ping';
const EVENT_TYPES = new Set<string>(WEBHOOK_EVENTS.map((e) => e.type));

export interface WebhookPayload {
  id: string;
  type: WebhookEventType;
  createdAt: string;
  data: {
    runId?: string;
    staticAdId?: string;
    batchId?: string;
    name: string;
    status: string;
    detail?: string | null;
    error?: string;
    links: { app?: string; api?: string; file?: string };
    [k: string]: unknown;
  };
}

export const MAX_ENDPOINTS = 20;
const KEEP_DELIVERIES = 50;
const TIMEOUT_MS = 10_000;
/** Waits before the 2nd, 3rd and 4th try. */
const RETRY_MS = [10_000, 60_000, 5 * 60_000];

// ── The public URL links are built on (the worker never sees a request) ──

const settingsFile = () => path.join(path.dirname(profileDir('flow')), 'webhook-settings.json');

export function publicUrl(): string {
  const s = readJson<{ publicUrl?: string }>(settingsFile(), () => ({}));
  return (s.publicUrl || process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

export function setPublicUrl(url: string): string {
  const u = checkUrl(url, 'The public URL');
  writeJson(settingsFile(), { publicUrl: `${u.origin}${u.pathname}`.replace(/\/+$/, '') });
  return publicUrl();
}

/**
 * The address a share link (/share/…) is built on, for someone on another computer:
 * the Public URL setting, else APP_URL, else this computer's office-network address
 * (desktop with staff access: CT_LAN_URL, desktop/main.ts). A loopback address
 * (127.0.0.1 / localhost, what the desktop app sets APP_URL to) never counts.
 * Null: none is known — the page builds the link on its own address
 * (lib/shareLink.ts says when only this computer can open it).
 */
export function shareBaseUrl(): string | null {
  const s = readJson<{ publicUrl?: string }>(settingsFile(), () => ({}));
  for (const u of [s.publicUrl, process.env.APP_URL, process.env.CT_LAN_URL]) {
    const v = u?.trim().replace(/\/+$/, '');
    if (v && /^https?:\/\//i.test(v) && !isLoopback(v)) return v;
  }
  return null;
}

/** A link: absolute on the public URL ("/runs/x" → "http://host/runs/x"); an absolute one is kept. */
export function absolute(p: string | null | undefined): string | undefined {
  if (!p) return undefined;
  if (/^https?:\/\//i.test(p)) return p;
  return `${publicUrl()}${p.startsWith('/') ? '' : '/'}${p}`;
}

function checkUrl(url: unknown, what = 'The URL'): URL {
  let u: URL;
  try {
    u = new URL(String(url ?? '').trim());
  } catch {
    throw new Error(`${what} is not a URL.`);
  }
  if (!/^https?:$/.test(u.protocol)) throw new Error(`${what} must start with http:// or https://.`);
  if (u.username || u.password) throw new Error(`${what} must not carry a user name or password.`);
  return u;
}

// ── Endpoints ──

const newSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;

function secretOf(row: { secret: Record<string, unknown> }): string {
  return isSealed(row.secret) ? unseal<string>(row.secret) : '';
}

function cleanEvents(events: unknown): string[] {
  if (!Array.isArray(events)) throw new Error('events must be a list of event types.');
  const out = [...new Set(events.map(String))];
  const bad = out.filter((e) => !EVENT_TYPES.has(e));
  if (bad.length) throw new Error(`Unknown event: ${bad.join(', ')}. Known: ${[...EVENT_TYPES].join(', ')}.`);
  return out;
}

export interface WebhookDeliveryView {
  id: string;
  eventId: string;
  eventType: string;
  attempt: number;
  ok: boolean;
  statusCode: number | null;
  ms: number;
  error: string | null;
  at: string;
}

export interface WebhookEndpointView {
  id: string;
  url: string;
  description: string;
  events: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastDelivery: WebhookDeliveryView | null;
  deliveries: WebhookDeliveryView[];
}

const viewDelivery = (d: typeof webhookDeliveries.$inferSelect): WebhookDeliveryView => ({
  id: d.id,
  eventId: d.eventId,
  eventType: d.eventType,
  attempt: d.attempt,
  ok: d.ok,
  statusCode: d.statusCode,
  ms: d.ms,
  error: d.error,
  at: d.at.toISOString(),
});

/** Every endpoint with its recent deliveries, newest first. Never the secret. */
export async function listEndpoints(): Promise<WebhookEndpointView[]> {
  const rows = await db.select().from(webhookEndpoints).orderBy(desc(webhookEndpoints.createdAt));
  const deliveries = rows.length ? await db.select().from(webhookDeliveries).orderBy(desc(webhookDeliveries.at)) : [];
  return rows.map((r) => {
    const mine = deliveries.filter((d) => d.endpointId === r.id).slice(0, KEEP_DELIVERIES).map(viewDelivery);
    return {
      id: r.id,
      url: r.url,
      description: r.description,
      events: r.events,
      enabled: r.enabled,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      lastDelivery: mine[0] ?? null,
      deliveries: mine,
    };
  });
}

export async function createEndpoint(input: { url: unknown; description?: unknown; events?: unknown; enabled?: unknown; createdBy?: string | null }): Promise<{ id: string; secret: string }> {
  const u = checkUrl(input.url);
  const events = cleanEvents(input.events ?? WEBHOOK_EVENTS.map((e) => e.type));
  if ((await db.select({ id: webhookEndpoints.id }).from(webhookEndpoints)).length >= MAX_ENDPOINTS) {
    throw Object.assign(new Error(`At most ${MAX_ENDPOINTS} webhooks — delete one you no longer use.`), { status: 409 });
  }
  const secret = newSecret();
  const [row] = await db
    .insert(webhookEndpoints)
    .values({
      url: u.toString(),
      description: typeof input.description === 'string' ? input.description.trim().slice(0, 200) : '',
      events,
      enabled: input.enabled === undefined ? true : Boolean(input.enabled),
      secret: seal(secret) as unknown as Record<string, unknown>,
      createdBy: input.createdBy ?? null,
    })
    .returning({ id: webhookEndpoints.id });
  return { id: row.id, secret };
}

/** Change url / description / events / enabled; false when there is no such endpoint. */
export async function updateEndpoint(id: string, input: { url?: unknown; description?: unknown; events?: unknown; enabled?: unknown }): Promise<boolean> {
  const set: Partial<typeof webhookEndpoints.$inferInsert> = { updatedAt: new Date() };
  if (input.url !== undefined) set.url = checkUrl(input.url).toString();
  if (input.description !== undefined) set.description = String(input.description ?? '').trim().slice(0, 200);
  if (input.events !== undefined) set.events = cleanEvents(input.events);
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') throw new Error('enabled must be true or false.');
    set.enabled = input.enabled;
  }
  const done = await db.update(webhookEndpoints).set(set).where(eq(webhookEndpoints.id, id)).returning({ id: webhookEndpoints.id });
  return done.length > 0;
}

export async function deleteEndpoint(id: string): Promise<boolean> {
  const done = await db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, id)).returning({ id: webhookEndpoints.id });
  return done.length > 0;
}

/** A new secret (the old one stops signing at once); returned this once. */
export async function rotateSecret(id: string): Promise<string | null> {
  const secret = newSecret();
  const done = await db
    .update(webhookEndpoints)
    .set({ secret: seal(secret) as unknown as Record<string, unknown>, updatedAt: new Date() })
    .where(eq(webhookEndpoints.id, id))
    .returning({ id: webhookEndpoints.id });
  return done.length ? secret : null;
}

// ── Signing and delivery ──

/** The X-CT-Signature header for this raw body. */
export function signature(secret: string, body: string, t = Math.floor(Date.now() / 1000)): string {
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

type Endpoint = typeof webhookEndpoints.$inferSelect;

async function record(endpointId: string, payload: WebhookPayload, attempt: number, r: { ok: boolean; statusCode: number | null; ms: number; error: string | null }) {
  try {
    await db.insert(webhookDeliveries).values({ endpointId, eventId: payload.id, eventType: payload.type, attempt, ...r });
    const keep = db
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, endpointId))
      .orderBy(desc(webhookDeliveries.at))
      .limit(KEEP_DELIVERIES);
    await db.delete(webhookDeliveries).where(and(eq(webhookDeliveries.endpointId, endpointId), notInArray(webhookDeliveries.id, keep)));
  } catch {
    /* the endpoint was deleted meanwhile, or the log is not writable: not worth failing anything */
  }
}

/** One POST. Never throws. */
async function attemptOnce(ep: Endpoint, payload: WebhookPayload, attempt: number): Promise<{ ok: boolean; statusCode: number | null; ms: number; error: string | null }> {
  const started = Date.now();
  let result: { ok: boolean; statusCode: number | null; error: string | null };
  try {
    const body = JSON.stringify(payload);
    const res = await fetch(ep.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'CreativeTool-Webhooks/1',
        'x-ct-event': payload.type,
        'x-ct-delivery': payload.id,
        'x-ct-attempt': String(attempt),
        'x-ct-signature': signature(secretOf(ep), body),
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.arrayBuffer().catch(() => null);
    result = { ok: res.status >= 200 && res.status < 300, statusCode: res.status, error: res.status >= 200 && res.status < 300 ? null : `HTTP ${res.status}` };
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    const msg = e?.name === 'TimeoutError' ? `No answer in ${TIMEOUT_MS / 1000} s` : e?.cause?.code || e?.cause?.message || e?.message || String(err);
    result = { ok: false, statusCode: null, error: String(msg).slice(0, 300) };
  }
  const r = { ...result, ms: Date.now() - started };
  await record(ep.id, payload, attempt, r);
  return r;
}

/**
 * Deliver to one endpoint: the first try now (awaited), the retries on their
 * own timers. Each retry reads the endpoint again — a deleted or disabled one,
 * or one no longer subscribed, is not tried again.
 */
async function deliver(ep: Endpoint, payload: WebhookPayload): Promise<{ ok: boolean; statusCode: number | null; ms: number; error: string | null }> {
  const first = await attemptOnce(ep, payload, 1);
  if (!first.ok && payload.type !== 'ping') scheduleRetry(ep.id, payload, 2);
  return first;
}

function scheduleRetry(endpointId: string, payload: WebhookPayload, attempt: number) {
  const wait = RETRY_MS[attempt - 2];
  if (wait === undefined) return;
  const t = setTimeout(() => {
    void (async () => {
      try {
        const [ep] = await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, endpointId));
        if (!ep || !ep.enabled || !ep.events.includes(payload.type)) return;
        const r = await attemptOnce(ep, payload, attempt);
        if (!r.ok) scheduleRetry(endpointId, payload, attempt + 1);
      } catch {
        /* never let a retry take the process down */
      }
    })();
  }, wait);
  // A retry never keeps a short script alive on its own; the app and the worker live on anyway.
  t.unref?.();
}

function newPayload(type: WebhookEventType, data: WebhookPayload['data']): WebhookPayload {
  return { id: randomUUID(), type, createdAt: new Date().toISOString(), data };
}

/**
 * Send an event to every enabled endpoint subscribed to it. Never throws.
 * Callers do not await it (`void emit(...)`): the promise resolves after the
 * first tries, the retries go on by themselves.
 */
export async function emit(type: Exclude<WebhookEventType, 'ping'>, data: WebhookPayload['data']): Promise<void> {
  try {
    const eps = (await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.enabled, true))).filter((e) => e.events.includes(type));
    if (!eps.length) return;
    const payload = newPayload(type, data);
    await Promise.all(eps.map((ep) => deliver(ep, payload)));
  } catch {
    /* a webhook must never fail a job */
  }
}

/** "Send test": a ping to this endpoint now (even when disabled), not retried; the result is returned. */
export async function sendPing(id: string): Promise<{ ok: boolean; statusCode: number | null; ms: number; error: string | null } | null> {
  const [ep] = await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, id));
  if (!ep) return null;
  const base = publicUrl();
  const payload = newPayload('ping', {
    name: 'Test from Creative Tool',
    status: 'ok',
    detail: 'This endpoint receives Creative Tool webhooks.',
    links: { app: `${base}/settings?tab=webhooks`, api: `${base}/api/settings/webhooks` },
  });
  return attemptOnce(ep, payload, 1);
}
