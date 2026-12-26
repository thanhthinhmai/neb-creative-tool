import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { paidOperation } from '../api/paid';

/**
 * The OpenAPI 3.0 document behind /docs. Each area of the API is described in
 * its own file under lib/openapi/parts (tags, paths and schemas); this joins
 * them with the parts every route shares: sign-in, error bodies, conventions.
 * Read from disk on each request, so editing a part shows on the next reload.
 */

interface Part {
  tags?: { name: string; description?: string }[];
  paths?: Record<string, Record<string, unknown>>;
  schemas?: Record<string, unknown>;
}

const PARTS_DIR = path.join(process.cwd(), 'lib', 'openapi', 'parts');

/** Tag order in the page: the way the app's menu reads. Tags not listed follow, A→Z. */
const TAG_ORDER = [
  'Auth',
  'Users',
  'AI Copywriter',
  'Video Ads',
  'Video Ads Batches',
  'Video Ads Templates',
  'Runs',
  'Segments',
  'QC & Auto-fix',
  'Editor',
  'Static Ads',
  'Videos',
  'Templates',
  'Channels',
  'Sales',
  'References',
  'Brand',
  'Share',
  'Accounts',
  'Account Health',
  'API Keys',
  'Proxies',
  'Plan Sign-ins',
  'Notifications',
  'Settings',
  'API Tokens',
  'Webhooks',
  'MCP',
  'Guide',
  'Backup',
  'System',
  'Models',
  'Pricing',
];

const DESCRIPTION = `REST API of Creative Flow: AI Copywriter, Video Ads, Static Ads, the video library, and the accounts, keys, proxies and settings behind them.

### Conventions
- Every route lives under \`/api\` on the app's own origin (Next.js route handlers in \`app/api/**/route.ts\`). There is no version prefix.
- Responses are **not** wrapped in an envelope: each route returns its own JSON object. Many write routes answer \`{ ok: true, ... }\`, often with a \`note\` meant to be shown to the user.
- Errors are \`{ error: string }\` with a 4xx/5xx status. The message is written for the person using the app and is shown as is.
- Ids are UUIDs unless a route says otherwise. Times are ISO strings in rows read from Postgres and epoch milliseconds in the account files.
- Long work (drawing frames, making clips, rendering, exports) is not done in the request: the route writes the state and the **worker** (\`npm run worker\`) picks it up. Such routes return at once; poll the matching GET for progress.
- Calls marked **[Paid]** spend money or plan credits on an outside service (OpenAI/ChatGPT, Google Flow/Veo, fal, ElevenLabs, Anthropic), directly or by handing paid work to the worker. A paid job that has started is never sent again to another account. They accept an \`Idempotency-Key\` header: a retry with the same key gets the first answer back instead of starting the work twice.
- File fields of multipart uploads accept an http(s) URL instead of a file; the app downloads it with the same size and type limits (public addresses only).

### For agents
- **MCP**: \`POST /api/mcp\` is an MCP server (Streamable HTTP) with tools for the main flows plus \`list_operations\`, \`describe_operation\` and \`api_request\` for everything else. Same \`Authorization\` header; every rule below applies to its calls. Claude Code: \`claude mcp add --transport http creative-tool <origin>/api/mcp --header "Authorization: Bearer ct_…"\`.
- **Webhooks**: instead of polling, register an endpoint in Settings › Webhooks. The app POSTs a signed JSON event when work finishes: \`run.frames_ready\` (frame review waiting), \`run.clips_ready\`, \`run.ready\` (export URL in \`data.links.file\`), \`run.failed\`, \`static.ready\` / \`static.failed\`, \`batch.done\`. Verify \`X-CT-Signature\` (\`t=…,v1=\` HMAC-SHA256 of \`"<t>.<raw body>"\` with the endpoint secret), answer 2xx within 10 s and de-duplicate on \`X-CT-Delivery\`. Failures are retried after 10 s, 1 min and 5 min. Payloads are under the Webhooks tag.

### Authentication
- **API token** (\`token\`): \`Authorization: Bearer ct_…\`, made by the owner under **Settings › API tokens** for scripts and AI agents. Click **Authorize** above and paste it to try calls with it. It acts as the user who made it, limited to the token's role (member or owner), and works wherever the session works except \`/api/auth/users\`, \`/api/auth/password\`, \`/api/settings/tokens\` and \`/api/settings/webhooks\`, which answer **403** to a token. Each token has rules checked before the route runs: allowed addresses (**403**), requests a minute (**429** + \`Retry-After\`), *may spend* for [Paid] calls (**403**) and paid calls a day (**429**, resets at midnight). Every token request is logged (Settings › API tokens › Requests). Only its SHA-256 is stored; the token is shown once. The reference itself (\`/docs-json\`) accepts the token too, so an agent can read it first.
- **Session cookie** (\`session\`): \`ct_session\`, set by \`POST /api/auth/login\` and cleared by \`POST /api/auth/logout\`. The browser sends it by itself, so "Try it out" on this page works once you are signed in to the app.
- \`proxy.ts\` checks every request. Without a valid session or token an API call gets **401** \`{ "error": "Sign in first." }\`.
- Roles: \`owner\` and \`member\`. The accounts, proxies, API keys, notifications, settings, plan sign-ins and user management routes are **owner only**: a member gets **403** \`{ "error": "Only the owner can do this." }\`.
- Public, no session: \`/api/health\`, \`/api/auth/state\`, \`/api/auth/setup\`, \`/api/auth/login\`, \`/api/auth/logout\` and the review links \`/api/share/*\`.`;

/** Routes a token can never use (lib/auth/server.ts requireUser browserOnly), with their sub-paths. */
const BROWSER_ONLY = ['/api/auth/users', '/api/auth/password', '/api/settings/tokens', '/api/settings/webhooks', '/api/settings/backup-db', '/api/settings/meta', '/api/settings/scrapecreators', '/api/settings/sales', '/api/channels/meta'];
const browserOnly = (p: string) => BROWSER_ONLY.some((b) => p === b || p.startsWith(`${b}/`));

const PAID_NOTE =
  "\n\n**Paid.** Spends money or plan credits. With an API token this needs *May spend* on the token and counts toward its paid calls a day (403 / 429 otherwise). Send an `Idempotency-Key` header so a retried request returns the first answer instead of starting the work again.";

const SHARED_SCHEMAS = {
  ErrorResponseDto: {
    type: 'object',
    required: ['error'],
    properties: { error: { type: 'string', description: 'What went wrong, written for the user.', example: 'not found' } },
  },
  OkResponseDto: {
    type: 'object',
    required: ['ok'],
    properties: { ok: { type: 'boolean', enum: [true], example: true } },
  },
  UnauthorizedResponseDto: {
    type: 'object',
    required: ['error'],
    description: 'Returned by proxy.ts when the ct_session cookie is missing, expired or unknown.',
    properties: { error: { type: 'string', example: 'Sign in first.' } },
  },
  ForbiddenResponseDto: {
    type: 'object',
    required: ['error'],
    description: 'Returned by proxy.ts when a member calls an owner-only route.',
    properties: { error: { type: 'string', example: 'Only the owner can do this.' } },
  },
};

export async function buildSpec(): Promise<Record<string, unknown>> {
  const files = (await readdir(PARTS_DIR).catch(() => [] as string[])).filter((f) => f.endsWith('.json')).sort();
  const tags = new Map<string, { name: string; description?: string }>();
  const paths: Record<string, Record<string, unknown>> = {};
  const schemas: Record<string, unknown> = { ...SHARED_SCHEMAS };

  for (const file of files) {
    let part: Part;
    try {
      part = JSON.parse(await readFile(path.join(PARTS_DIR, file), 'utf8'));
    } catch {
      continue; // a part being written right now; it shows on the next load
    }
    for (const t of part.tags ?? []) if (!tags.has(t.name)) tags.set(t.name, t);
    for (const [p, ops] of Object.entries(part.paths ?? {})) paths[p] = { ...paths[p], ...ops };
    Object.assign(schemas, part.schemas ?? {});
  }

  const rank = (name: string) => {
    const i = TAG_ORDER.indexOf(name);
    return i === -1 ? TAG_ORDER.length : i;
  };
  const orderedTags = [...tags.values()].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
  // Wherever the session cookie works, an API token works too (an alternative, not both).
  for (const [p, ops] of Object.entries(paths)) {
    if (browserOnly(p)) continue;
    for (const op of Object.values(ops) as { security?: Record<string, string[]>[] }[]) {
      if (op.security?.some((s) => 'session' in s) && !op.security.some((s) => 'token' in s)) op.security = [...op.security, { token: [] }];
    }
  }
  // Paid calls: marked, with the Idempotency-Key header and what a token's rules can answer.
  for (const [p, ops] of Object.entries(paths)) {
    for (const [method, raw] of Object.entries(ops)) {
      if (!paidOperation(method, p.replace(/{[^}]+}/g, "x"))) continue;
      const op = raw as { summary?: string; description?: string; parameters?: unknown[]; responses?: Record<string, unknown>; [k: string]: unknown };
      op["x-paid"] = true;
      if (op.summary && !op.summary.startsWith("[Paid]")) op.summary = "[Paid] " + op.summary;
      op.description = (op.description ?? "") + PAID_NOTE;
      op.parameters = [...(op.parameters ?? []), { $ref: "#/components/parameters/IdempotencyKey" }];
      op.responses = {
        ...op.responses,
        "403": op.responses?.["403"] ?? { description: "API token without spending allowed, or its address is not allowed.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponseDto" } } } },
        "409": op.responses?.["409"] ?? { description: "A request with the same Idempotency-Key is still running.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponseDto" } } } },
        "422": { description: "The Idempotency-Key was used before for a different request.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponseDto" } } } },
        "429": op.responses?.["429"] ?? { description: "API token over its requests a minute (Retry-After) or its paid calls a day.", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponseDto" } } } },
      };
    }
  }
  const orderedPaths = Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b)));

  return {
    openapi: '3.0.0',
    info: { title: 'Creative Flow API', description: DESCRIPTION, version: '1.0', contact: {} },
    servers: [],
    tags: orderedTags,
    paths: orderedPaths,
    components: {
      securitySchemes: {
        token: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'ct_<43 characters>',
          description: 'API token from Settings › API tokens, sent as `Authorization: Bearer ct_…`. Acts as the user who made it, limited to the token role. Refused (403) by /api/auth/users, /api/auth/password and /api/settings/tokens.',
        },
        session: {
          type: 'apiKey',
          in: 'cookie',
          name: 'ct_session',
          description: 'Session token set as an httpOnly cookie by `POST /api/auth/login`. Checked by `proxy.ts` on every non-public request.',
        },
      },
      schemas,
      parameters: {
        IdempotencyKey: {
          name: 'Idempotency-Key',
          in: 'header',
          required: false,
          description:
            'Any unique string (1–200 printable characters), e.g. a UUID, kept 24 hours per caller. The same key with the same request replays the first answer (header `Idempotent-Replayed: true`); with a different request it gets 422; while the first is still running, 409. A 5xx answer frees the key so it can be retried.',
          schema: { type: 'string', maxLength: 200, example: 'c1f9a8e2-5b7d-4e1a-9f3c-2d6b8a0e4f17' },
        },
      },
    },
    security: [{ session: [] }, { token: [] }],
  };
}
