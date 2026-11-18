// Step 0 of the Flow API plan: run ONE job the old way (clicking Flow's page) on one account and record
// every request the page makes to Google — auth, uploads, generate, status, reCAPTCHA — to docs/flow-api/.
// Tokens and cookies are cut short in the log; long strings (base64 images) are trimmed.
//   npx tsx --env-file=.env.local scripts/qc-arena/sniff-flow.ts <account e.g. flow> image ["prompt"]
//   npx tsx --env-file=.env.local scripts/qc-arena/sniff-flow.ts <account> video <startImage> [endImage] ["prompt"]
// These drive Flow's page (its own requests are what they record), not the API path.
process.env.FLOW_MODE = 'ui';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page, Request } from 'playwright-core';
import { attach, type BrowserAccount } from '../../lib/browser/chrome';
import { flowImage, flowVideo } from '../../lib/browser/flow';
import { save } from '../../lib/storage';

const [account, kind = 'image', ...rest] = process.argv.slice(2) as [BrowserAccount, string, ...string[]];
const SECRET = /^(authorization|cookie|set-cookie|x-goog-api-key|x-client-data|x-goog-authuser)$/i;
const cut = (s: string) => (s.length > 24 ? `${s.slice(0, 16)}…(${s.length})` : s);

/** Trim long strings anywhere in a JSON value (base64 images, tokens) so the log stays readable. */
function trim(v: unknown, key = ''): unknown {
  if (typeof v === 'string') {
    if (/token|recaptcha|bearer|access/i.test(key)) return cut(v);
    return v.length > 400 ? `${v.slice(0, 200)}…(${v.length} chars)` : v;
  }
  if (Array.isArray(v)) return v.map((x) => trim(x, key));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trim(x, k)]));
  return v;
}
function body(text: string | null): unknown {
  if (!text) return null;
  // batchexecute: form-encoded f.req=<json>&at=<xsrf>
  if (/^(f\.req|at)=/.test(text) || /&f\.req=/.test(text)) {
    const form = Object.fromEntries(new URLSearchParams(text));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(form)) {
      if (k === 'at') out.at = cut(v);
      else if (k === 'f.req') {
        try {
          // [[[rpcid, "<inner json string>", null, "generic"]]]
          const outer = JSON.parse(v) as [string, string, unknown, string][][];
          out['f.req'] = outer[0].map(([rpc, inner, a, b]) => {
            let parsed: unknown = inner;
            try {
              parsed = JSON.parse(inner);
            } catch {}
            return { rpc, args: trim(parsed), a, b };
          });
        } catch {
          out['f.req'] = trim(v);
        }
      } else out[k] = trim(v);
    }
    return out;
  }
  // batchexecute responses start with )]}' and hold length-prefixed JSON chunks.
  if (text.startsWith(")]}'")) {
    const items: unknown[] = [];
    for (const line of text.split('\n')) {
      if (!line.startsWith('[')) continue;
      try {
        for (const row of JSON.parse(line) as unknown[][]) {
          if (row[0] === 'wrb.fr' && typeof row[2] === 'string') {
            let inner: unknown = row[2];
            try {
              inner = JSON.parse(row[2]);
            } catch {}
            items.push({ rpc: row[1], data: trim(inner) });
          } else items.push(trim(row));
        }
      } catch {}
    }
    return items;
  }
  try {
    return trim(JSON.parse(text));
  } catch {
    return text.length > 1500 ? `${text.slice(0, 1500)}…(${text.length} chars)` : text;
  }
}
const headers = (h: Record<string, string>) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k, SECRET.test(k) ? cut(v) : v]));
const wanted = (r: Request) =>
  /googleapis\.com|labs\.google|flow\.google\.com|recaptcha|google\.com\/(recaptcha|js)/.test(r.url()) &&
  !/google-analytics|play\.google\.com\/log/.test(r.url()) &&
  !['image', 'font', 'stylesheet', 'media'].includes(r.resourceType()) &&
  !/\.(js|css|woff2?|png|svg|ico)(\?|$)/.test(r.url());

const log: unknown[] = [];
const t0 = Date.now();

/** Wrap grecaptcha.enterprise.execute in the page so the site key and action of each call show in the console. */
async function hookCaptcha(page: Page) {
  await page
    .evaluate(() => {
      const w = window as unknown as { grecaptcha?: { enterprise?: { execute?: (...a: unknown[]) => Promise<string>; __hooked?: boolean } } };
      const e = w.grecaptcha?.enterprise;
      if (!e?.execute || e.__hooked) return;
      const orig = e.execute.bind(e);
      e.execute = (...a: unknown[]) => {
        console.log('[sniff-captcha]', JSON.stringify(a));
        return orig(...a);
      };
      e.__hooked = true;
    })
    .catch(() => {});
}

(async () => {
  const { browser, context } = await attach(account);
  const watch = (page: Page) => {
    page.on('console', (m) => {
      if (m.text().startsWith('[sniff-captcha]')) log.push({ t: Date.now() - t0, captcha: m.text().slice(16) });
    });
    page.on('framenavigated', () => setTimeout(() => hookCaptcha(page), 3000));
  };
  const watchWs = (page: Page) =>
    page.on('websocket', (ws) => {
      log.push({ t: Date.now() - t0, websocket: ws.url() });
      ws.on('framereceived', (f) => log.push({ t: Date.now() - t0, wsIn: String(f.payload).slice(0, 600) }));
      ws.on('framesent', (f) => log.push({ t: Date.now() - t0, wsOut: String(f.payload).slice(0, 600) }));
    });
  context.pages().forEach(watchWs);
  context.on('page', watchWs);
  context.pages().forEach(watch);
  context.on('page', watch);
  const hooker = setInterval(() => context.pages().forEach(hookCaptcha), 2000);

  context.on('requestfinished', async (req) => {
    if (!wanted(req)) return;
    const res = await req.response().catch(() => null);
    const entry: Record<string, unknown> = {
      t: Date.now() - t0,
      method: req.method(),
      url: req.url().replace(/([?&](access_token|key)=)[^&]+/g, '$1…'),
      type: req.resourceType(),
      reqHeaders: headers(await req.allHeaders().catch(() => ({}))),
      reqBody: body(req.postData()),
      status: res?.status() ?? null,
    };
    const ct = res ? ((await res.allHeaders().catch(() => ({}))) as Record<string, string>)['content-type'] ?? '' : '';
    if (res && /json|text|protobuf/.test(ct)) entry.resBody = body(await res.text().catch(() => null));
    else entry.resType = ct;
    log.push(entry);
  });
  // Every request seen (even ones that never finish), host + path only, to spot calls the filter misses.
  const seen: string[] = [];
  (globalThis as { seen?: string[] }).seen = seen;
  context.on('request', (req) => {
    if (!['image', 'font', 'stylesheet', 'media'].includes(req.resourceType())) seen.push(`${Date.now() - t0} ${req.method()} ${req.resourceType()} ${req.url().split('?')[0].slice(0, 160)}`);
  });
  context.on('requestfailed', (req) => {
    if (wanted(req)) log.push({ t: Date.now() - t0, method: req.method(), url: req.url(), failed: req.failure()?.errorText });
  });

  let result = '';
  try {
    if (kind === 'video') {
      const [startFile, endFile, prompt = 'The camera slowly pushes in while the subject turns and smiles.'] = rest;
      const out = await flowVideo({ prompt, aspectRatio: '9:16', lengthS: 8, startFile, endFile: endFile || null, account });
      result = (await save({ data: out.data, ext: out.ext, key: `flow-sniff|${Date.now()}` })).url;
    } else {
      const [prompt = 'A white ceramic coffee mug on a wooden table by a window, soft morning light, photo'] = rest;
      const out = await flowImage({ prompt, aspectRatio: '9:16', referenceFiles: [], account });
      result = (await save({ data: out.data, ext: out.ext, key: `flow-sniff|${Date.now()}` })).url;
    }
  } catch (e) {
    result = `FAIL ${e instanceof Error ? e.message : e}`;
  } finally {
    clearInterval(hooker);
    await new Promise((r) => setTimeout(r, 2000));
    const dir = path.join(process.cwd(), 'docs', 'flow-api');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `sniff-${kind}-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify({ account, kind, result, seconds: (Date.now() - t0) / 1000, requests: log, seen: (globalThis as { seen?: string[] }).seen }, null, 2));
    console.log(result);
    console.log('LOG', file, `${log.length} entries`);
    await browser.close().catch(() => {});
    process.exit(0);
  }
})();
