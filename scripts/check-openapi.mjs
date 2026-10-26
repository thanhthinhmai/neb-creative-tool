// Checks the API docs (lib/openapi/parts) against the code: every exported
// method of every app/api/**/route.ts is documented, nothing documented is
// gone, and every $ref points at a schema that exists.
//   node scripts/check-openapi.mjs
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const walk = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

const code = new Set();
for (const file of walk(path.join(root, 'app', 'api')).filter((f) => f.endsWith('route.ts'))) {
  const route =
    '/' +
    path
      .relative(path.join(root, 'app'), path.dirname(file))
      .split(path.sep)
      .map((s) => s.replace(/^\[(.+)\]$/, '{$1}'))
      .join('/');
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) code.add(`${m[1]} ${route}`);
}

const partsDir = path.join(root, 'lib', 'openapi', 'parts');
const docs = new Set();
const schemas = new Set(['ErrorResponseDto', 'OkResponseDto', 'UnauthorizedResponseDto', 'ForbiddenResponseDto']);
const refs = [];
const opIds = new Map();
const problems = [];
for (const f of readdirSync(partsDir).filter((f) => f.endsWith('.json'))) {
  let part;
  try {
    part = JSON.parse(readFileSync(path.join(partsDir, f), 'utf8'));
  } catch (e) {
    problems.push(`${f}: not valid JSON (${e.message})`);
    continue;
  }
  for (const [p, ops] of Object.entries(part.paths ?? {}))
    for (const [m, op] of Object.entries(ops)) {
      docs.add(`${m.toUpperCase()} ${p}`);
      if (!op.operationId) problems.push(`${f}: ${m} ${p} has no operationId`);
      else if (opIds.has(op.operationId)) problems.push(`duplicate operationId ${op.operationId} (${opIds.get(op.operationId)} and ${f})`);
      else opIds.set(op.operationId, f);
      if (!op.tags?.length) problems.push(`${f}: ${m} ${p} has no tag`);
    }
  for (const s of Object.keys(part.schemas ?? {})) schemas.add(s);
  JSON.stringify(part, (k, v) => {
    if (k === '$ref' && typeof v === 'string') refs.push([f, v]);
    return v;
  });
}

for (const c of code) if (!docs.has(c)) problems.push(`not documented: ${c}`);
for (const d of docs) if (!code.has(d)) problems.push(`documented but not in the code: ${d}`);
for (const [f, r] of refs) {
  const name = r.replace('#/components/schemas/', '');
  if (!schemas.has(name)) problems.push(`${f}: missing schema ${r}`);
}

console.log(`${code.size} operations in the code, ${docs.size} documented, ${schemas.size} schemas.`);
if (problems.length) {
  console.log(problems.join('\n'));
  process.exit(1);
}
console.log('OK');
