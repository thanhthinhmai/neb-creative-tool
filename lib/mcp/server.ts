import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod';
import { callApi, PathError, type CallContext, type CallInput, type CallResult } from './call';
import { describeOperation, findOperation, listOperations, loadSpec } from './spec';

/**
 * The MCP server behind /api/mcp: Creative-tool as tools for an AI agent.
 *
 * Every tool calls the app's own /api routes over HTTP as the caller (their
 * API token or session), so the API's rules apply unchanged. Generic tools
 * (list_operations, describe_operation, api_request) reach every endpoint;
 * the curated ones cover the main flows with the right bodies.
 *
 * Built fresh for each request (stateless transport); registering the tools
 * is cheap.
 */

const PAID = 'PAID — spends money/credits (outside AI services and brand credits). Ask the user to confirm before calling it.';
const URL_NOTE = 'File fields take http(s) URLs: the app downloads them (public addresses only, same size and type limits as an upload).';
const DEFAULT_MAX = 40_000;

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const SPEND = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

const uuid = z.string().describe('A UUID.');
const idemKey = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe('Optional Idempotency-Key: sending the same key again within 24 h replays the first answer instead of spending twice. Use a fresh random value per intended action.');

// ---------------------------------------------------------------- output

/** Long strings cut, long arrays cut, deep objects summarised — for list answers. */
function compact(v: unknown, strMax: number, depth = 0): unknown {
  if (typeof v === 'string') return v.length > strMax ? `${v.slice(0, strMax)}… (+${v.length - strMax} chars)` : v;
  if (Array.isArray(v)) {
    if (depth >= 5) return `[${v.length} items]`;
    const items = v.slice(0, 60).map((x) => compact(x, strMax, depth + 1));
    return v.length > 60 ? [...items, `… ${v.length - 60} more`] : items;
  }
  if (v && typeof v === 'object') {
    if (depth >= 5) return `{${Object.keys(v).length} fields}`;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, compact(x, strMax, depth + 1)]));
  }
  return v;
}

/**
 * A list answer an agent can scan: every array of rows becomes one flat line
 * per row — its plain fields (strings cut at 120), with nested objects left
 * out and arrays given as a count. The get_* tools give a row in full.
 */
function listView(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return compact(body, 160);
  const row = (r: unknown) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return compact(r, 120);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) {
      if (Array.isArray(v)) out[`${k}Count`] = v.length;
      else if (v === null || typeof v !== 'object') out[k] = compact(v, 120);
    }
    return out;
  };
  return Object.fromEntries(
    Object.entries(body).map(([k, v]) => [k, Array.isArray(v) && v.some((x) => x && typeof x === 'object') ? v.map(row) : compact(v, 160)]),
  );
}

function text(value: unknown, maxChars = DEFAULT_MAX, isError = false): CallToolResult {
  let s = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (s.length > maxChars) s = `${s.slice(0, maxChars)}\n… [truncated: ${s.length - maxChars} more characters. Narrow the request, or raise maxChars.]`;
  return { content: [{ type: 'text', text: s }], ...(isError ? { isError: true } : {}) };
}

interface AnswerOpts {
  maxChars?: number;
  compactStrings?: number;
  /** A list: one flat line per row (listView). */
  list?: boolean;
}

function answer(r: CallResult, opts: AnswerOpts = {}): CallToolResult {
  const body = r.status >= 400 ? r.body : opts.list ? listView(r.body) : opts.compactStrings ? compact(r.body, opts.compactStrings) : r.body;
  return text({ status: r.status, ...(r.kind !== 'json' ? { contentType: r.contentType, kind: r.kind } : {}), body }, opts.maxChars, r.status >= 400);
}

async function run(ctx: CallContext, input: CallInput, opts?: AnswerOpts): Promise<CallToolResult> {
  try {
    return answer(await callApi(ctx, input), opts);
  } catch (err) {
    if (err instanceof PathError) return text({ error: err.message }, DEFAULT_MAX, true);
    if ((err as Error)?.name === 'AbortError') return text({ error: 'The request was cancelled.' }, DEFAULT_MAX, true);
    return text({ error: `Could not reach the API: ${(err as Error)?.message ?? String(err)}` }, DEFAULT_MAX, true);
  }
}

// ---------------------------------------------------------------- server

export function createMcpServer(ctx: CallContext): McpServer {
  const server = new McpServer(
    { name: 'creative-tool', title: 'Creative-tool', version: '1.0.0' },
    {
      capabilities: { tools: {}, resources: {} },
      instructions: [
        'Creative-tool makes ads: AI Copywriter (chat that writes copy and saves documents), Video Ads (clone a reference video or reuse a template for a product), Script → Ads runs (video from a script, with a frame review before the clips are paid for), and Static Ads (clone a reference image ad for a product).',
        'You act as the user who made the API token, with its role; owner-only and brand rules apply as in the app.',
        'Start with the curated tools for the main flows. For anything else, call list_operations, then describe_operation, then api_request.',
        'Tools and operations marked PAID spend money or plan credits: tell the user what it will do (and the estimate when there is one, e.g. GET /api/social/templates/{id}/estimate) and get their confirmation first. Pass an idempotencyKey so a retry never spends twice.',
        'Long work (frames, clips, renders, clones) runs in the background: the call answers at once; poll the matching get_* tool for progress.',
        URL_NOTE,
      ].join('\n'),
    },
  );

  // ------------------------------------------------------------ generic

  server.registerTool(
    'list_operations',
    {
      title: 'List API operations',
      description:
        'List the Creative-tool REST API operations from its OpenAPI reference: method, path, summary, tag and whether it is PAID (spends money/credits). Filter by tag (e.g. "Runs", "Video Ads", "Static Ads", "AI Copywriter") and/or search words. Use describe_operation for one operation in full, and api_request to call it.',
      inputSchema: {
        tag: z.string().optional().describe('Only this tag (case-insensitive), e.g. "Static Ads".'),
        search: z.string().optional().describe('Words that must all appear in the method, path, summary, tag or description.'),
        paidOnly: z.boolean().optional().describe('Only the operations that spend money/credits.'),
      },
      annotations: READ,
    },
    async ({ tag, search, paidOnly }) => {
      const spec = await loadSpec();
      const ops = listOperations(spec, { tag, search, paidOnly });
      return text({
        count: ops.length,
        tags: (spec.tags ?? []).map((t) => t.name),
        operations: ops.map((o) => `${o.method} ${o.path}${o.paid ? ' [PAID]' : ''} — ${o.summary} (${o.tag})`),
      });
    },
  );

  server.registerTool(
    'describe_operation',
    {
      title: 'Describe one API operation',
      description:
        'Full detail of one API operation: description, path/query parameters, request body schema and responses, with schema $refs resolved. Give method + path (a concrete path like /api/runs/<uuid> also matches /api/runs/{id}) or the operationId.',
      inputSchema: {
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional().describe('HTTP method; default GET.'),
        path: z.string().optional().describe('API path, e.g. /api/static/clone or /api/runs/{id}.'),
        operationId: z.string().optional().describe('operationId instead of method + path, e.g. StaticAds_clone.'),
        depth: z.number().int().min(0).max(4).optional().describe('How many levels of $ref to resolve (default 2).'),
        maxChars: z.number().int().min(1000).max(200_000).optional().describe(`Cut the answer at this many characters (default ${DEFAULT_MAX}).`),
      },
      annotations: READ,
    },
    async ({ method, path, operationId, depth, maxChars }) => {
      if (!path && !operationId) return text({ error: 'Give path (with method) or operationId.' }, DEFAULT_MAX, true);
      const spec = await loadSpec();
      const found = findOperation(spec, { method, path, operationId });
      if (!found) return text({ error: `No such operation. Use list_operations to find it.` }, DEFAULT_MAX, true);
      return text(describeOperation(spec, found, depth ?? 2), maxChars);
    },
  );

  server.registerTool(
    'api_request',
    {
      title: 'Call any API route',
      description: [
        'Call any Creative-tool API route (path under /api/) as the signed-in user and get back the status and the JSON answer (cut to maxChars).',
        'Look the route up first with list_operations / describe_operation. JSON bodies go in `json`; multipart forms in `form` (a field with a list is sent once per item).',
        URL_NOTE,
        'Streaming answers (text/event-stream) are read to the end and summarised (joined text + the other events). Binary files are not included; you get their URL.',
        `Some operations are ${PAID} list_operations marks them [PAID].`,
      ].join(' '),
      inputSchema: {
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
        path: z.string().describe('Path under /api/, with path parameters filled in, e.g. /api/runs/3f1c9a2e-7b4d-4e8a-9c21-5d6e7f8a9b0c. A query string is allowed.'),
        query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe('Query parameters.'),
        json: z.unknown().optional().describe('JSON request body.'),
        form: z
          .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number(), z.boolean()]))]))
          .optional()
          .describe('multipart/form-data fields instead of json. File fields: give http(s) URLs.'),
        idempotencyKey: idemKey,
        maxChars: z.number().int().min(1000).max(200_000).optional().describe(`Cut the answer at this many characters (default ${DEFAULT_MAX}).`),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ method, path, query, json, form, idempotencyKey, maxChars }) => {
      if (json !== undefined && form) return text({ error: 'Give json or form, not both.' }, DEFAULT_MAX, true);
      return run(ctx, { method, path, query, json, form, idempotencyKey }, { maxChars });
    },
  );

  // ------------------------------------------------------------ videos & runs

  server.registerTool(
    'list_videos',
    {
      title: 'List videos',
      description:
        'List the active brand\'s videos. "script" = the 25 newest Script → Ads runs (with the credit balance); "video_ads" = the 30 newest Video Ads projects (a project has a runId once its video run exists). Default both. Long fields are shortened; use get_run / get_video_ads_project for one in full.',
      inputSchema: {
        source: z.enum(['all', 'script', 'video_ads']).optional().describe('Which list; default all.'),
      },
      annotations: READ,
    },
    async ({ source }) => {
      const s = source ?? 'all';
      try {
        const [scriptRuns, videoAds] = await Promise.all([
          s === 'video_ads' ? null : callApi(ctx, { method: 'GET', path: '/api/runs' }),
          s === 'script' ? null : callApi(ctx, { method: 'GET', path: '/api/social' }),
        ]);
        const bad = [scriptRuns, videoAds].find((r) => r && r.status >= 400);
        if (bad) return answer(bad);
        return text({
          ...(scriptRuns ? { scriptRuns: listView(scriptRuns.body) } : {}),
          ...(videoAds ? { videoAdsProjects: listView(videoAds.body) } : {}),
        });
      } catch (err) {
        return text({ error: `Could not reach the API: ${(err as Error).message}` }, DEFAULT_MAX, true);
      }
    },
  );

  server.registerTool(
    'get_run',
    {
      title: 'Get a run',
      description:
        'One video run (Script → Ads or the run of a Video Ads project) with its shots (segments: frames, clips, prompts, status), prices and cost so far. status "awaiting_frame_review" means the frames are drawn and wait for approve_frame_review; "failed"/"cancelled" can be retried with retry_run; "done" means the video is finished. Long text fields are shortened unless full is true.',
      inputSchema: {
        runId: uuid.describe('Run id.'),
        full: z.boolean().optional().describe('Return every field unshortened (can be large).'),
      },
      annotations: READ,
    },
    async ({ runId, full }) =>
      run(ctx, { method: 'GET', path: `/api/runs/${encodeURIComponent(runId)}` }, full ? { maxChars: 120_000 } : { compactStrings: 400 }),
  );

  server.registerTool(
    'approve_frame_review',
    {
      title: 'Approve the frame review (PAID)',
      description: `${PAID} Approves a run waiting at the frame review (status awaiting_frame_review): the worker then makes the video clips, the expensive part (video vendor, paid per generated second). Check the frames with get_run first and show the user. Answers at once; poll get_run.`,
      inputSchema: { runId: uuid.describe('Run id.'), idempotencyKey: idemKey },
      annotations: SPEND,
    },
    async ({ runId, idempotencyKey }) => run(ctx, { method: 'POST', path: `/api/runs/${encodeURIComponent(runId)}/approve`, idempotencyKey }),
  );

  server.registerTool(
    'retry_run',
    {
      title: 'Retry a run (PAID)',
      description: `${PAID} Hands a failed or stopped run back to the worker, keeping the frames and clips already made: only the missing frames (paid image calls, then it stops at the frame review again) or the missing clips (paid video generation) are made. Answers at once; poll get_run.`,
      inputSchema: { runId: uuid.describe('Run id.'), idempotencyKey: idemKey },
      annotations: SPEND,
    },
    async ({ runId, idempotencyKey }) => run(ctx, { method: 'POST', path: `/api/runs/${encodeURIComponent(runId)}/retry`, idempotencyKey }),
  );

  // ------------------------------------------------------------ video ads

  server.registerTool(
    'list_video_ads_projects',
    {
      title: 'List Video Ads projects',
      description: 'The 30 newest Video Ads projects of the active brand (status, product, kind, runId once the run exists). Long fields shortened; use get_video_ads_project for one.',
      inputSchema: {},
      annotations: READ,
    },
    async () => run(ctx, { method: 'GET', path: '/api/social' }, { list: true }),
  );

  server.registerTool(
    'get_video_ads_project',
    {
      title: 'Get a Video Ads project',
      description:
        'One Video Ads project with its pipeline state and unit prices. After make_video_from_template, poll this until status is "created" (runId set; then follow the run with get_run) or "failed".',
      inputSchema: { projectId: uuid.describe('Video Ads project id.'), full: z.boolean().optional().describe('Every field unshortened.') },
      annotations: READ,
    },
    async ({ projectId, full }) =>
      run(ctx, { method: 'GET', path: `/api/social/${encodeURIComponent(projectId)}` }, full ? { maxChars: 120_000 } : { compactStrings: 400 }),
  );

  server.registerTool(
    'list_video_ads_templates',
    {
      title: 'List Video Ads templates',
      description:
        'The active brand\'s Video Ads templates (finished videos saved for reuse): id, name, preview, shot count, whether it speaks, uses. Make a new video from one with make_video_from_template; GET /api/social/templates/{id}/estimate (via api_request) gives the cost first.',
      inputSchema: {},
      annotations: READ,
    },
    async () => run(ctx, { method: 'GET', path: '/api/social/templates' }, { list: true }),
  );

  server.registerTool(
    'make_video_from_template',
    {
      title: 'Make a video from a template (PAID)',
      description: `${PAID} Starts a new Video Ads project from a template for another product: adapts the shots and spoken lines (Claude), voices them (ElevenLabs), holds credits for the template's estimate and draws the frames (paid image calls), then stops at the frame review. Get the estimate first (api_request GET /api/social/templates/{id}/estimate) and confirm with the user. Answers at once with the project; poll get_video_ads_project until status "created", then get_run. ${URL_NOTE}`,
      inputSchema: {
        templateId: uuid.describe('Template id (list_video_ads_templates).'),
        productName: z.string().min(1).describe('Product name.'),
        photoUrls: z.array(z.string().url()).min(1).max(10).describe('1–10 product photo URLs (front and back at least), PNG/JPEG/WebP, up to 15MB each.'),
        name: z.string().optional().describe('Project name; default "<productName> · template".'),
        notes: z.string().optional().describe('Free notes, stored as the brief.'),
        productFacts: z.string().optional().describe('What is true about the product (e.g. "Patch on the RIGHT sleeve").'),
        lettering: z.enum(['stitched', 'printed']).optional().describe('How the lettering on the product is made.'),
        talent: z.string().optional().describe('Who stands in for a person.'),
        adKind: z.enum(['social', 'ugc', 'vsl']).optional().describe("Kind of ad; default the template's."),
        textMode: z.enum(['onscreen', 'captions', 'none']).optional().describe('Words on screen.'),
        voiceId: z.string().optional().describe("Voice id; default the template's."),
        imageProvider: z.string().optional().describe('Image model id (GET /api/image-models); default the environment\'s.'),
        videoProvider: z.string().optional().describe('Video model id (GET /api/video-models); default the environment\'s.'),
        idempotencyKey: idemKey,
      },
      annotations: SPEND,
    },
    async ({ templateId, photoUrls, idempotencyKey, ...fields }) =>
      run(ctx, {
        method: 'POST',
        path: `/api/social/templates/${encodeURIComponent(templateId)}/use`,
        form: { ...fields, photos: photoUrls },
        idempotencyKey,
      }),
  );

  // ------------------------------------------------------------ static ads

  server.registerTool(
    'list_static_ads',
    {
      title: 'List static ads',
      description: 'The active brand\'s static (image) ads, most recently changed first, with the total count. Filter by search text or status. Long fields shortened; use get_static_ad for one.',
      inputSchema: {
        q: z.string().max(100).optional().describe('Search in the ad name or product title.'),
        status: z.enum(['ready', 'working', 'failed', 'queued', 'review']).optional().describe('review = ads with a reviewer verdict.'),
        limit: z.number().int().min(1).max(500).optional().describe('How many (default 48).'),
      },
      annotations: READ,
    },
    async ({ q, status, limit }) => run(ctx, { method: 'GET', path: '/api/static', query: { q, status, limit } }, { list: true }),
  );

  server.registerTool(
    'get_static_ad',
    {
      title: 'Get a static ad',
      description: 'One static ad: status (queued → working → ready or failed), the exported sizes (image URLs), its design, QC and review verdict.',
      inputSchema: { adId: uuid.describe('Static ad id.'), full: z.boolean().optional().describe('Every field unshortened.') },
      annotations: READ,
    },
    async ({ adId, full }) =>
      run(ctx, { method: 'GET', path: `/api/static/${encodeURIComponent(adId)}` }, full ? { maxChars: 120_000 } : { compactStrings: 400 }),
  );

  server.registerTool(
    'clone_static_ad',
    {
      title: 'Clone a static ad (PAID)',
      description: `${PAID} Clones a reference image ad for a product (Claude designs it, Chrome renders every size, Claude checks it). Give ONE reference: referenceId (library, GET /api/static/references) or referenceUrl (an image URL or a Meta Ad Library link). Give ONE product: productLink (product page), or photoUrls + productName. Answers at once with the ad (status queued); poll get_static_ad. ${URL_NOTE}`,
      inputSchema: {
        referenceId: uuid.optional().describe('A reference of the library.'),
        referenceUrl: z.string().url().optional().describe('Reference ad: an image URL or a Meta Ad Library link.'),
        productLink: z.string().url().optional().describe('Product page URL (Shopify, Etsy, any page with Open Graph / JSON-LD).'),
        photoUrls: z.array(z.string().url()).max(10).optional().describe('Product photo URLs instead of a product page (needs productName).'),
        productName: z.string().optional().describe('Product name; required with photoUrls.'),
        facts: z.string().optional().describe('What is true of the product (with photoUrls).'),
        example: z.string().max(300).optional().describe("A personalised product's example personalisation."),
        language: z.enum(['en', 'vi', 'es', 'fr', 'de', 'pt', 'ja', 'th', 'id']).optional().describe('Language of the words; default English.'),
        sizes: z.array(z.string()).optional().describe('Size ids: 1:1, 4:5, 9:16, 1.91:1, 2:3, 300x250, 336x280, 300x600, 728x90, 320x50, 160x600 or custom:WxH. Default the four Meta sizes.'),
        headlines: z.array(z.string()).max(12).optional().describe('Headline ideas to use.'),
        idempotencyKey: idemKey,
      },
      annotations: SPEND,
    },
    async ({ referenceId, referenceUrl, photoUrls, sizes, headlines, idempotencyKey, ...rest }) => {
      if (!referenceId && !referenceUrl) return text({ error: 'Give referenceId or referenceUrl.' }, DEFAULT_MAX, true);
      if (!rest.productLink && !photoUrls?.length) return text({ error: 'Give productLink, or photoUrls with productName.' }, DEFAULT_MAX, true);
      if (photoUrls?.length && !rest.productName) return text({ error: 'productName is required with photoUrls.' }, DEFAULT_MAX, true);
      return run(ctx, {
        method: 'POST',
        path: '/api/static/clone',
        form: {
          ...rest,
          referenceId,
          referenceLink: referenceUrl,
          photos: photoUrls,
          sizes: sizes?.join(','),
          headlines: headlines?.join('\n'),
        },
        idempotencyKey,
      });
    },
  );

  // ------------------------------------------------------------ AI Copywriter

  server.registerTool(
    'list_copywriter_conversations',
    {
      title: 'List AI Copywriter chats',
      description: "The active brand's AI Copywriter chats, most recent first (no messages; get_copywriter_conversation for one).",
      inputSchema: {},
      annotations: READ,
    },
    async () => run(ctx, { method: 'GET', path: '/api/flo/conversations' }, { list: true }),
  );

  server.registerTool(
    'get_copywriter_conversation',
    {
      title: 'Get an AI Copywriter chat',
      description: 'One AI Copywriter chat with its messages and what it made (documents, images, clips).',
      inputSchema: { conversationId: uuid.describe('Chat id.'), maxChars: z.number().int().min(1000).max(200_000).optional() },
      annotations: READ,
    },
    async ({ conversationId, maxChars }) =>
      run(ctx, { method: 'GET', path: `/api/flo/conversations/${encodeURIComponent(conversationId)}` }, { maxChars: maxChars ?? 80_000 }),
  );

  server.registerTool(
    'list_copywriter_documents',
    {
      title: 'List AI Copywriter documents',
      description: "The active brand's saved documents (brand brief, documents, research, images, clips) with a short snippet each. get_copywriter_document gives the full text.",
      inputSchema: {
        kind: z.enum(['brand_brief', 'document', 'research', 'image', 'video']).optional(),
        q: z.string().optional().describe('Search in the title and body.'),
      },
      annotations: READ,
    },
    async ({ kind, q }) => run(ctx, { method: 'GET', path: '/api/flo/documents', query: { kind, q } }, { list: true }),
  );

  server.registerTool(
    'get_copywriter_document',
    {
      title: 'Get an AI Copywriter document',
      description: 'One saved document in full.',
      inputSchema: { documentId: uuid.describe('Document id.'), maxChars: z.number().int().min(1000).max(200_000).optional() },
      annotations: READ,
    },
    async ({ documentId, maxChars }) =>
      run(ctx, { method: 'GET', path: `/api/flo/documents/${encodeURIComponent(documentId)}` }, { maxChars: maxChars ?? 80_000 }),
  );

  server.registerTool(
    'copywriter_send_message',
    {
      title: 'Message the AI Copywriter (PAID)',
      description: `${PAID} Sends a message to the AI Copywriter (Claude, with the brand voice and saved documents) and waits for the whole reply (up to 5 minutes). Returns the reply text, the steps it took, the chat id (pass it as conversationId to continue the chat) and the documents/images/clips this turn saved. Each turn uses Claude plan usage or API money; createMode "image"/"video" also spends brand credits on image/video generation. Start a message with a slash command (e.g. "/hooks …") or set skill to run a skill.`,
      inputSchema: {
        message: z.string().min(1).describe('What to ask.'),
        conversationId: uuid.optional().describe('Chat to continue; omit to start a new one.'),
        skill: z
          .string()
          .optional()
          .describe('Skill id, e.g. brand, research, teardown, angles, bigidea, hooks, headlines, loops, script, ugc, advertorial, native, fromref, doctor, captions, visual-direction, format-script, email.'),
        createMode: z.enum(['document', 'research', 'image', 'video']).optional().describe('What this turn should save: a document, research, an image (PAID credits) or a video clip (PAID credits).'),
        model: z.enum(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']).optional(),
        idempotencyKey: idemKey,
      },
      annotations: SPEND,
    },
    async ({ message, conversationId, skill, createMode, model, idempotencyKey }) => {
      const started = Date.now();
      let r: CallResult;
      try {
        r = await callApi(ctx, { method: 'POST', path: '/api/flo/chat', json: { message, conversationId, skill, createMode, model }, idempotencyKey });
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return text({ error: 'The request was cancelled; the reply was stopped.' }, DEFAULT_MAX, true);
        return text({ error: `Could not reach the API: ${(err as Error)?.message ?? String(err)}` }, DEFAULT_MAX, true);
      }
      if (r.kind !== 'sse') return answer(r);
      const sse = r.body as { text: string; events: Record<string, unknown>[] };
      const conv = sse.events.find((e) => e.type === 'conversation');
      const done = sse.events.find((e) => e.type === 'done');
      const error = sse.events.find((e) => e.type === 'error');
      const backend = sse.events.find((e) => e.type === 'backend')?.backend;
      let saved: unknown[] = [];
      if (conv?.id) {
        const c = await callApi(ctx, { method: 'GET', path: `/api/flo/conversations/${encodeURIComponent(String(conv.id))}` }).catch(() => null);
        const artifacts = (c?.body as { artifacts?: { createdAt?: string }[] } | null)?.artifacts ?? [];
        saved = artifacts.filter((a) => !a.createdAt || Date.parse(a.createdAt) >= started - 5_000);
      }
      return text(
        {
          ok: Boolean(done) && !error,
          conversationId: conv?.id ?? null,
          title: conv?.title ?? null,
          backend: backend ?? null,
          reply: typeof done?.text === 'string' ? done.text : sse.text,
          steps: ((done?.activity as { label?: string }[] | undefined) ?? sse.events.filter((e) => e.type === 'activity')).map((a) => (a as { label?: string }).label),
          savedThisTurn: saved,
          ...(error ? { error: error.message } : {}),
        },
        80_000,
        Boolean(error),
      );
    },
  );

  // ------------------------------------------------------------ resources

  server.registerResource(
    'openapi',
    'creative-tool://openapi',
    { title: 'Creative-tool OpenAPI reference', description: 'The full OpenAPI 3 document of the API (same as /docs-json).', mimeType: 'application/json' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(await loadSpec()) }] }),
  );

  return server;
}
