// Checks a packed desktop app (release-build/) before it is released. Run by
// GitHub Actions after `npm run desktop:pack`, on the OS it was built for:
//   1. the tools it ships run (a macOS program that is not signed, or built
//      for the wrong CPU, is killed at start): ffmpeg, pg_dump, Real-ESRGAN,
//      Claude Code, Postgres; on macOS the app's signature holds;
//   2. the app starts as a team server on an empty data folder (database,
//      migrations, the app server, the worker) and answers /api/health;
//   3. `--quit` stops it with everything it started.
// Usage: node scripts/desktop-smoke.mjs [--tools-only]
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const mac = process.platform === 'darwin';
const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name);
let failed = false;

function fail(msg) {
  console.error(`✕ ${msg}`);
  failed = true;
}

/** The unpacked app electron-builder left next to the installer. */
function findApp() {
  const out = path.join(root, 'release-build');
  for (const d of readdirSync(out)) {
    const dir = path.join(out, d);
    if (mac && existsSync(path.join(dir, 'CreativeTool.app'))) {
      const app = path.join(dir, 'CreativeTool.app');
      return { app, bin: path.join(app, 'Contents', 'MacOS', 'CreativeTool'), res: path.join(app, 'Contents', 'Resources') };
    }
    if (!mac && existsSync(path.join(dir, 'CreativeTool.exe'))) return { app: dir, bin: path.join(dir, 'CreativeTool.exe'), res: path.join(dir, 'resources') };
  }
  throw new Error('No unpacked app in release-build/ (run npm run desktop:pack first).');
}

function first(...candidates) {
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

/** Runs a shipped program; fine when it started and ended by itself (any exit code, no signal). */
function tool(name, file, args, wantText) {
  if (!file) return fail(`${name}: not in the app`);
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 60_000, windowsHide: true });
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.error) return fail(`${name}: ${r.error.message}`);
  if (r.signal) return fail(`${name}: killed by ${r.signal} (not signed for this Mac, or the wrong CPU)`);
  if (wantText && !wantText.test(text)) return fail(`${name}: unexpected output (exit ${r.status}): ${text.slice(0, 300)}`);
  console.log(`✓ ${name}: ${text.trim().split('\n')[0].slice(0, 100)}`);
}

function checkTools({ app, res }) {
  const appDir = path.join(res, 'app');
  const nm = path.join(appDir, 'node_modules');
  const vendor = path.join(res, 'vendor');
  tool('ffmpeg', first(path.join(nm, 'ffmpeg-static', exe('ffmpeg'))), ['-version'], /ffmpeg version/);
  tool('pg_dump', first(path.join(vendor, 'pgtools', exe('pg_dump')), path.join(vendor, 'pgtools', 'bin', exe('pg_dump'))), ['--version'], /PostgreSQL\) 16/);
  tool('Real-ESRGAN', first(path.join(vendor, 'upscaler', exe('realesrgan-ncnn-vulkan'))), ['-h'], /Usage|realesrgan/i);
  const sdk = readdirSync(path.join(nm, '@anthropic-ai')).find((d) => d.startsWith('claude-agent-sdk-'));
  tool('Claude Code', sdk ? first(path.join(nm, '@anthropic-ai', sdk, exe('claude'))) : null, ['--version'], /\d+\.\d+/);
  const pgPkg = readdirSync(path.join(nm, '@embedded-postgres'))[0];
  tool('Postgres', pgPkg ? first(path.join(nm, '@embedded-postgres', pgPkg, 'native', 'bin', exe('postgres'))) : null, ['--version'], /PostgreSQL\) 16/);
  if (mac) {
    const r = spawnSync('codesign', ['--verify', '--deep', '--strict', app], { encoding: 'utf8' });
    if (r.status !== 0) fail(`signature: ${r.stderr.trim()}`);
    else console.log('✓ signature (ad-hoc) holds');
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function health() {
  for (let port = 3210; port < 3220; port++) {
    const ok = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) })
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) return port;
  }
  return null;
}

async function checkStart({ bin }) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ct-smoke-'));
  const data = path.join(tmp, 'data');
  const env = { ...process.env, CT_USER_DATA: path.join(tmp, 'user'), CT_DATA_DIR: data, CT_MODE: 'host' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = spawn(bin, [], { env, stdio: 'inherit' });
  let exited = false;
  const done = new Promise((r) => app.once('exit', (code) => ((exited = true), r(code))));
  try {
    let port = null;
    for (let i = 0; i < 120 && !port && !exited; i++) {
      await sleep(2000);
      port = await health();
    }
    if (!port) return fail(exited ? 'the app quit while starting' : 'the app did not answer /api/health within 4 minutes');
    console.log(`✓ the app started as a team server (port ${port})`);
    await sleep(5000); // the worker settles
    // A licensed build opens its window signed in, without a password (lib/auth/desktop.ts).
    if (process.env.CT_LICENSE_KEY) {
      const log = path.join(data, 'logs', 'desktop.log');
      const signedIn = () => existsSync(log) && readFileSync(log, 'utf8').includes('sign-in by license: ok');
      for (let i = 0; i < 15 && !signedIn(); i++) await sleep(1000);
      if (signedIn()) console.log('✓ the license key signed the window in');
      else fail('the license key did not sign the window in');
    }
    spawn(bin, ['--quit'], { env, stdio: 'ignore' });
    const code = await Promise.race([done, sleep(90_000).then(() => 'timeout')]);
    if (code === 'timeout') return fail('--quit did not stop the app within 90 s');
    console.log(`✓ --quit stopped it (exit ${code})`);
    await sleep(2000);
    if (await health()) fail('the app server still answers after quitting');
    if (existsSync(path.join(data, 'db', 'cluster', 'postmaster.pid'))) fail('Postgres is still running after quitting');
  } finally {
    if (!exited) app.kill('SIGKILL');
    const logs = path.join(data, 'logs');
    if (failed && existsSync(logs)) {
      for (const f of readdirSync(logs)) {
        console.log(`\n----- ${f} (last lines)`);
        console.log(readFileSync(path.join(logs, f), 'utf8').split('\n').slice(-40).join('\n'));
      }
    }
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* a file still held: the runner is thrown away anyway */
    }
  }
}

const found = findApp();
console.log(`app: ${found.app}`);
checkTools(found);
if (!process.argv.includes('--tools-only')) await checkStart(found);
if (failed) {
  console.error('\nThe desktop app is not ready to release.');
  process.exit(1);
}
console.log('\nThe desktop app passed.');
