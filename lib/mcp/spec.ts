import { buildSpec } from '../openapi/spec';
import { paidOperation } from '../api/paid';

/**
 * The API reference (lib/openapi, the same document as /docs-json) made easy
 * for an agent to scan: one line per operation, then one operation in full
 * with its schemas resolved.
 */

type Spec = Record<string, unknown> & {
  tags?: { name: string; description?: string }[];
  paths?: Record<string, Record<string, Op>>;
  components?: { schemas?: Record<string, unknown> };
};
interface Op {
  summary?: string;
  description?: string;
  tags?: string[];
  operationId?: string;
  parameters?: unknown[];
  requestBody?: unknown;
  responses?: Record<string, unknown>;
  security?: unknown;
  'x-paid'?: boolean;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

export async function loadSpec(): Promise<Spec> {
  return (await buildSpec()) as Spec;
}

export interface OperationLine {
  method: string;
  path: string;
  summary: string;
  tag: string;
  operationId?: string;
  paid: boolean;
}

export function isPaid(method: string, path: string, op?: Op): boolean {
  return Boolean(op?.['x-paid']) || paidOperation(method, path) !== null;
}

export function listOperations(spec: Spec, opts: { tag?: string; search?: string; paidOnly?: boolean } = {}): OperationLine[] {
  const out: OperationLine[] = [];
  const tag = opts.tag?.trim().toLowerCase();
  const words = (opts.search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  for (const [path, ops] of Object.entries(spec.paths ?? {})) {
    for (const m of METHODS) {
      const op = ops[m];
      if (!op) continue;
      const line: OperationLine = {
        method: m.toUpperCase(),
        path,
        summary: op.summary ?? '',
        tag: op.tags?.[0] ?? '',
        operationId: op.operationId,
        paid: isPaid(m, path, op),
      };
      if (tag && !(op.tags ?? []).some((t) => t.toLowerCase() === tag)) continue;
      if (opts.paidOnly && !line.paid) continue;
      if (words.length) {
        const hay = `${line.method} ${path} ${line.summary} ${(op.tags ?? []).join(' ')} ${op.operationId ?? ''} ${op.description ?? ''}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) continue;
      }
      out.push(line);
    }
  }
  return out;
}

/** Replace $refs with the schema they name, `depth` levels deep; deeper ones stay as { $ref }. */
function resolve(node: unknown, schemas: Record<string, unknown>, depth: number, seen: string[] = []): unknown {
  if (Array.isArray(node)) return node.map((n) => resolve(n, schemas, depth, seen));
  if (!node || typeof node !== 'object') return node;
  const obj = node as Record<string, unknown>;
  if (typeof obj.$ref === 'string') {
    const name = obj.$ref.replace('#/components/schemas/', '');
    if (depth <= 0 || seen.includes(name) || !(name in schemas)) return { $ref: obj.$ref };
    return { 'x-schema': name, ...(resolve(schemas[name], schemas, depth - 1, [...seen, name]) as object) };
  }
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, resolve(v, schemas, depth, seen)]));
}

/** Find an operation by method + path (a concrete path like /api/runs/123 matches /api/runs/{id}) or by operationId. */
export function findOperation(spec: Spec, q: { method?: string; path?: string; operationId?: string }): { method: string; path: string; op: Op } | null {
  const entries = Object.entries(spec.paths ?? {}).flatMap(([path, ops]) =>
    METHODS.filter((m) => ops[m]).map((m) => ({ method: m.toUpperCase(), path, op: ops[m] as Op })),
  );
  if (q.operationId) {
    const id = q.operationId.trim().toLowerCase();
    return entries.find((e) => e.op.operationId?.toLowerCase() === id) ?? null;
  }
  if (!q.path) return null;
  const method = (q.method ?? 'GET').toUpperCase();
  const pathOnly = q.path.split('?')[0].replace(/\/+$/, '') || '/';
  const exact = entries.find((e) => e.method === method && e.path === pathOnly);
  if (exact) return exact;
  return entries.find((e) => e.method === method && new RegExp(`^${e.path.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(pathOnly)) ?? null;
}

export function describeOperation(spec: Spec, found: { method: string; path: string; op: Op }, depth = 2): Record<string, unknown> {
  const schemas = spec.components?.schemas ?? {};
  const { op, method, path } = found;
  const others = Object.keys(spec.paths?.[path] ?? {})
    .filter((m) => m.toUpperCase() !== method)
    .map((m) => m.toUpperCase());
  return {
    method,
    path,
    operationId: op.operationId,
    tags: op.tags,
    summary: op.summary,
    paid: isPaid(method, path, op),
    ...(isPaid(method, path, op) ? { paidNote: 'PAID — spends money or plan credits. Ask the user to confirm before calling it.' } : {}),
    description: op.description,
    parameters: resolve(op.parameters ?? [], schemas, depth),
    requestBody: resolve(op.requestBody ?? null, schemas, depth),
    responses: resolve(op.responses ?? {}, schemas, depth),
    otherMethodsOnThisPath: others,
    note: 'Call it with the api_request tool. Path parameters go into the path itself. File fields of multipart forms take http(s) URLs (sent as text in the same field).',
  };
}
