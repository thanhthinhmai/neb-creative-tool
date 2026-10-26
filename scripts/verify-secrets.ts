/**
 * Prove an API key cannot escape the server. Run: npm run verify:secrets
 *
 * Two things make this worth a permanent check rather than a one-off read:
 *
 *   1. Every API route hands `err.message` straight to the browser. That is the
 *      right behaviour — the user needs to know why generation failed — but it
 *      means any provider that echoes credentials into an error message would
 *      publish them to the client, and nothing in the type system stops that.
 *
 *   2. Secrets leak by accident, not by design. A `NEXT_PUBLIC_` rename, a new
 *      `console.log(config)`, or a client component reaching for a provider
 *      module all look harmless in review and are invisible at runtime.
 *
 * The live half plants a key made of an unmistakable sentinel, provokes a real
 * 401 from each vendor, and asserts the sentinel appears NOWHERE in the error —
 * not in `.message`, not in any field hanging off it. No real key is ever read,
 * printed, or sent.
 */
import { readFileSync, existsSync } from 'node:fs';
import { FalImageProvider } from '../lib/providers/fal';
import { ElevenLabsTTSProvider } from '../lib/providers/elevenlabs';
import { describeDbError } from '../lib/db';

/** Distinctive enough that a substring match cannot be a coincidence. */
const SENTINEL = 'ZZSENTINELKEYZZ9f3a71c4d2e8';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

/** Everything reachable from an error: message, own props, causes, JSON form. */
function surfaceOf(err: unknown): string {
  const parts: string[] = [];
  const visit = (e: unknown, depth: number) => {
    if (!e || depth > 3) return;
    if (typeof e === 'string') return void parts.push(e);
    if (e instanceof Error) {
      parts.push(e.message, e.stack ?? '');
      for (const k of Object.getOwnPropertyNames(e)) {
        try {
          parts.push(JSON.stringify((e as unknown as Record<string, unknown>)[k]) ?? '');
        } catch {
          /* circular — the fields we care about are scalars */
        }
      }
      visit((e as { cause?: unknown }).cause, depth + 1);
      return;
    }
    try {
      parts.push(JSON.stringify(e) ?? '');
    } catch {
      /* ignore */
    }
  };
  visit(err, 0);
  return parts.join('\n');
}

async function main() {
  // ── Static: the ways a secret reaches the browser without any request ─────
  console.log('\n── build-time exposure ──');

  // Anything NEXT_PUBLIC_ is inlined into the client bundle verbatim.
  const envText = existsSync('.env.local') ? readFileSync('.env.local', 'utf8') : '';
  const publicVars = [...envText.matchAll(/^\s*(NEXT_PUBLIC_[A-Z0-9_]+)\s*=/gm)].map((m) => m[1]);
  const publicSecrets = publicVars.filter((v) => /KEY|TOKEN|SECRET|PASSWORD|DATABASE/i.test(v));
  check(
    'no NEXT_PUBLIC_ variable looks like a secret',
    publicSecrets.length === 0,
    publicVars.length ? `public vars: ${publicVars.join(', ')}` : 'no public vars set',
  );

  const gitignore = existsSync('.gitignore') ? readFileSync('.gitignore', 'utf8') : '';
  check(
    '.gitignore excludes env files',
    /^\s*\.env\*?/m.test(gitignore),
    gitignore ? 'matched .env pattern' : 'no .gitignore',
  );

  console.log('\n── a 401 must not echo the credential ──');

  // Plant sentinels. Real values are neither read nor restored from here: the
  // process exits at the end of this script.
  process.env.FAL_KEY = `fal-${SENTINEL}`;
  process.env.ELEVENLABS_API_KEY = `el-${SENTINEL}`;

  const probes: { name: string; run: () => Promise<unknown> }[] = [
    {
      name: 'fal image',
      run: () =>
        new FalImageProvider().generate({ prompt: 'a cube', aspectRatio: '9:16' }),
    },
    {
      name: 'ElevenLabs TTS',
      run: () =>
        new ElevenLabsTTSProvider().synthesize({
          text: 'hello',
          voiceId: 'JBFqnCBsd6RMkjVDRZzb',
          speed: 1,
        }),
    },
  ];

  for (const probe of probes) {
    let err: unknown;
    try {
      await probe.run();
      check(`${probe.name}: a bad key is rejected`, false, 'the call SUCCEEDED — sentinel accepted?');
      continue;
    } catch (e) {
      err = e;
    }

    const surface = surfaceOf(err);

    // An offline machine produces a network error, not a vendor 401. That says
    // nothing about leakage either way, so report it rather than passing.
    const reachedVendor = /\b40[13]\b|unauthor|forbidden|invalid|api[_ -]?key/i.test(surface);
    if (!reachedVendor) {
      console.log(`SKIP  ${probe.name}: vendor not reached — ${surface.split('\n')[0].slice(0, 70)}`);
      continue;
    }

    check(
      `${probe.name}: the key is absent from the whole error surface`,
      !surface.includes(SENTINEL),
      surface.includes(SENTINEL)
        ? 'SENTINEL FOUND — this error would be returned to the browser'
        : `${surface.length} chars scanned, clean`,
    );
  }

  // ── The database banner is rendered in the browser ───────────────────────
  //
  // describeDbError() feeds the "Database not reachable" banner on /vsl, so
  // whatever it returns is published to whoever loads the page. DATABASE_URL
  // carries a password, and pg errors sometimes quote the conninfo they were
  // given — so the banner is a credential sink unless it is checked.
  console.log('\n── the database banner cannot carry credentials ──');

  const fakeConn = `postgres://admin:${SENTINEL}@db.internal:5432/prod`;
  const shapes: [string, unknown][] = [
    ['a pg error quoting the conninfo', new Error(`could not connect to server: ${fakeConn}`)],
    [
      'a wrapped error with the conninfo underneath',
      Object.assign(new Error('Failed query: select 1'), {
        cause: new Error(`connection string ${fakeConn} refused`),
      }),
    ],
  ];

  for (const [label, err] of shapes) {
    const shown = describeDbError(err);
    check(
      `the banner text omits the password (${label})`,
      !shown.includes(SENTINEL),
      shown.slice(0, 70),
    );
  }

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
