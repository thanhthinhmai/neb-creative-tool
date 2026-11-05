/**
 * npm run gpt:schema -- https://<public address of the app> [out.json]
 *
 * The OpenAPI document to paste into a custom GPT's Actions (ChatGPT ›
 * Explore GPTs › Create › Configure › Actions): the main video operations of
 * this app's API (lib/openapi), cut to what ChatGPT accepts —
 *   - a handful of operations, not the 182 of /docs-json;
 *   - JSON request bodies only (Actions send nothing else): file fields as URLs;
 *   - descriptions of at most 300 characters;
 *   - the public https address the GPT calls as its server.
 * Authentication is set in the GPT itself: API Key, Bearer, the app's API token.
 */
import { writeFileSync } from 'node:fs';
import { buildSpec } from '../lib/openapi/spec';

const OPERATIONS = [
  // Videos: list, follow, approve the frame review, retry, stop
  'Runs_list',
  'Runs_get',
  'Runs_approve',
  'Runs_retry',
  'Runs_stop',
  'Runs_listExports',
  // One shot: edit its words, redraw / regenerate it
  'Segments_update',
  'Segments_generate',
  // Video Ads from a reference video
  'Social_listProjects',
  'Social_createProject',
  'Social_getProject',
  'Social_updateProject',
  'Social_estimateProject',
  'Social_addPhotos',
  'Social_createRun',
  // Video Ads from a saved template
  'SocialTemplates_list',
  'SocialTemplates_estimate',
  'SocialTemplates_use',
  // The finished video
  'Editor_export',
  'Editor_getExport',
  'Videos_share',
];

const MAX_DESCRIPTION = 300;

type Json = Record<string, unknown>;
type Op = Json & { operationId?: string; description?: string; summary?: string; requestBody?: { content?: Record<string, Json> } };

const short = (s: unknown) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length <= MAX_DESCRIPTION ? t : `${t.slice(0, MAX_DESCRIPTION - 1).replace(/\s+\S*$/, '')}…`;
};

/** Every #/components/<kind>/<name> a value points at ("schemas/Run", "parameters/IdempotencyKey"), followed through what they point at. */
function collectRefs(value: unknown, components: Record<string, Record<string, unknown>>, into: Set<string>) {
  if (!value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value as Json)) {
    if (k === '$ref' && typeof v === 'string' && v.startsWith('#/components/')) {
      const key = v.slice('#/components/'.length);
      if (!into.has(key)) {
        into.add(key);
        const [kind, name] = key.split('/');
        collectRefs(components[kind]?.[name], components, into);
      }
    } else collectRefs(v, components, into);
  }
}

/** Long descriptions anywhere in a schema, cut to the limit. */
function shorten(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shorten);
  if (!value || typeof value !== 'object') return value;
  const out: Json = {};
  for (const [k, v] of Object.entries(value as Json)) out[k] = k === 'description' && typeof v === 'string' ? short(v) : shorten(v);
  return out;
}

async function main() {
  const server = process.argv[2]?.trim().replace(/\/+$/, '');
  if (!server || !/^https:\/\//.test(server)) {
    console.error('Give the app\'s public https address: npm run gpt:schema -- https://app.example.com [out.json]');
    process.exit(1);
  }
  const out = process.argv[3]?.trim() || 'creative-tool-gpt-actions.json';
  const spec = (await buildSpec()) as Json & { paths: Record<string, Record<string, Op>>; components: Record<string, Record<string, unknown>> };

  const paths: Record<string, Record<string, unknown>> = {};
  const found = new Set<string>();
  for (const [path, ops] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(ops)) {
      if (!op?.operationId || !OPERATIONS.includes(op.operationId)) continue;
      found.add(op.operationId);
      const copy: Op = { ...op, summary: short(op.summary), description: short(op.description) };
      delete copy.security;
      const content = op.requestBody?.content;
      if (content) {
        const json = content['application/json'];
        if (!json) {
          console.error(`${op.operationId}: no JSON body, left out`);
          continue;
        }
        copy.requestBody = { ...op.requestBody, content: { 'application/json': json } };
      }
      (paths[path] ??= {})[method] = shorten(copy);
    }
  }
  const missing = OPERATIONS.filter((id) => !found.has(id));
  if (missing.length) console.error(`not in the API any more: ${missing.join(', ')}`);

  const names = new Set<string>();
  collectRefs(paths, spec.components, names);
  const components: Record<string, Record<string, unknown>> = {};
  for (const key of [...names].sort()) {
    const [kind, name] = key.split('/');
    (components[kind] ??= {})[name] = shorten(spec.components[kind]?.[name]);
  }

  const doc = {
    openapi: '3.1.0',
    info: {
      title: 'CreativeTool',
      version: '1.0.0',
      description: short('Make video ads with the CreativeTool app. Operations marked [Paid] spend credits: ask the user first and send an Idempotency-Key header.'),
    },
    servers: [{ url: server }],
    paths,
    components: { ...components, securitySchemes: { token: { type: 'http', scheme: 'bearer' } } },
    security: [{ token: [] }],
  };
  writeFileSync(out, JSON.stringify(doc, null, 2) + '\n');
  const count = Object.values(paths).reduce((n, ops) => n + Object.keys(ops).length, 0);
  console.log(`gpt-actions: ${count} operations, ${names.size} shared parts → ${out}`);
  process.exit(0);
}

void main();
