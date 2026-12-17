/**
 * The API calls that spend money or plan credits on an outside service
 * (Claude, ChatGPT/Codex, Google Flow/Veo, fal, ElevenLabs), directly or by
 * handing paid work to the worker (approve, retry, create, resume).
 *
 * Used by proxy.ts to stop API tokens without "can spend" and to count each
 * token's paid calls per day, by the idempotency wrapper, and by the docs
 * (each one is marked "Paid" with `x-paid: true`). A route is listed when any
 * of its actions can spend: the whole call counts as paid.
 * Pure rules, no server imports (proxy.ts loads this).
 */

export const PAID_OPERATIONS: { method: 'POST' | 'PATCH' | 'PUT' | 'DELETE'; path: string }[] = [
  { method: 'POST', path: '/api/flo/chat' },
  { method: 'POST', path: '/api/runs' },
  { method: 'POST', path: '/api/runs/{id}/approve' },
  { method: 'POST', path: '/api/runs/{id}/auto-fix' },
  { method: 'POST', path: '/api/runs/{id}/retry' },
  { method: 'POST', path: '/api/runs/{id}/transcript' },
  { method: 'POST', path: '/api/runs/{id}/variants' },
  { method: 'POST', path: '/api/runs/{id}/voice' },
  { method: 'POST', path: '/api/schedules/{id}/run' },
  { method: 'POST', path: '/api/schedules/proposals/{id}' },
  { method: 'POST', path: '/api/editor/{runId}/clips' },
  { method: 'POST', path: '/api/segments/{id}/generate' },
  { method: 'POST', path: '/api/social' },
  { method: 'POST', path: '/api/social/{id}/analyze' },
  { method: 'POST', path: '/api/social/{id}/create' },
  { method: 'POST', path: '/api/social/{id}/photos' },
  { method: 'POST', path: '/api/social/{id}/template' },
  { method: 'POST', path: '/api/social/{id}/voice' },
  { method: 'POST', path: '/api/social/batches' },
  { method: 'POST', path: '/api/social/batches/{id}' },
  { method: 'POST', path: '/api/social/templates/{id}/use' },
  { method: 'POST', path: '/api/static/{id}/copy' },
  { method: 'POST', path: '/api/static/{id}/do' },
  { method: 'POST', path: '/api/static/{id}/export' },
  { method: 'POST', path: '/api/static/{id}/render' },
  { method: 'POST', path: '/api/static/{id}/scene' },
  { method: 'POST', path: '/api/static/batch' },
  { method: 'POST', path: '/api/static/clone' },
  { method: 'POST', path: '/api/templates/fit' },
  { method: 'POST', path: '/api/templates/save' },
  { method: 'POST', path: '/api/video-edit' },
  { method: 'POST', path: '/api/video-edit/{id}/chat' },
];

const MATCHERS = PAID_OPERATIONS.map((op) => ({
  method: op.method,
  path: op.path,
  re: new RegExp(`^${op.path.replace(/\{[^}]+\}/g, '[^/]+')}$`),
}));

/** The documented path of a paid call ("/api/runs/{id}/approve"), or null when the call spends nothing. */
export function paidOperation(method: string, pathname: string): string | null {
  const m = method.toUpperCase();
  return MATCHERS.find((x) => x.method === m && x.re.test(pathname))?.path ?? null;
}
