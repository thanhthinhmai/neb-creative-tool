// Opens an isolated copy of the desktop app for UI testing (one per test area).
//
//   node scripts/ui-test/launch.mjs <area> [--fresh] [--cdp 9333]   start (or restart) it
//   node scripts/ui-test/launch.mjs <area> --quit                    quit it
//
// Each area gets its own folder under %TEMP%/ct-uitest/<area> (user = Electron
// profile + single-instance lock, data = embedded Postgres, generated files,
// sign-ins). Never touches the real app (E:\Creative Tool, port 3210).
// --fresh wipes that folder and copies only STATIC account files from the real
// data (API keys, proxies, settings, vault key; not the account list). Chrome profiles (Flow, ChatGPT,
// Meta) and OAuth sign-ins (Claude plan, Codex) are never copied: a cloned
// Google session or a refreshed OAuth token can sign the real app out.
// The window is driven over CDP: see scripts/ui-test/run.mts.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const area = args.find((a) => !a.startsWith('--'));
if (!area || !/^[a-z0-9-]+$/.test(area)) {
  console.error('usage: node scripts/ui-test/launch.mjs <area> [--fresh] [--quit] [--cdp 9333]');
  process.exit(1);
}
const cdpIdx = args.indexOf('--cdp');
const cdp = cdpIdx >= 0 ? Number(args[cdpIdx + 1]) : 9333;
const REAL = process.env.CT_REAL_DATA || 'E:\\Creative Tool';
// Area "real": this project's code on the user's REAL setup (%APPDATA%\CreativeTool, its data
// folder, live sign-ins). Only with the installed app quit (same data, same port 3210), never
// --fresh. Back up first (pg_dump + browser\*.json); quit, then reopen the installed app after.
const REAL_MODE = area === 'real';
const base = path.join(os.tmpdir(), 'ct-uitest', area);
const user = path.join(base, 'user');
const data = REAL_MODE ? REAL : path.join(base, 'data');
const env = REAL_MODE ? { ...process.env } : { ...process.env, CT_USER_DATA: user, CT_DATA_DIR: data, CT_MODE: 'host' };
delete env.ELECTRON_RUN_AS_NODE;
if (REAL_MODE) for (const k of ['CT_USER_DATA', 'CT_DATA_DIR', 'CT_MODE']) delete env[k];
if (REAL_MODE && args.includes('--fresh')) {
  console.error('--fresh is never allowed on the real data.');
  process.exit(1);
}

function killLeftovers() {
  const pidFile = path.join(data, 'desktop-pids.json');
  if (!existsSync(pidFile)) return;
  try {
    const pids = Object.values(JSON.parse(readFileSync(pidFile, 'utf8'))).flat().filter((p) => typeof p === 'number');
    for (const pid of pids) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {}
}

/** Processes of this copy: Electron (by its CDP flag) and its children (Postgres, Next, worker: by the area folder). */
function ours() {
  const r = spawnSync('powershell', ['-NoProfile', '-Command',
    `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*remote-debugging-port=${cdp}*' -or $_.CommandLine -like '*ct-uitest?${area}?*' } | ForEach-Object { $_.ProcessId }`], { encoding: 'utf8' });
  return (r.stdout || '').split(/\s+/).map(Number).filter((p) => p && p !== process.pid);
}

// Asks the app to quit (it stops the worker, Next and Postgres itself), waits,
// then force-kills whatever is left. Force-killing first leaves Postgres running
// and holding the CDP port (it inherited the socket).
async function quit() {
  spawnSync(process.execPath, ['desktop/run.mjs', '--quit'], { env, stdio: 'inherit', timeout: 30000 });
  const until = Date.now() + 60000;
  while (Date.now() < until && ours().length) await new Promise((r) => setTimeout(r, 2000));
  killLeftovers();
  for (const pid of ours()) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
}

async function cdpUp() {
  try {
    const r = await fetch(`http://127.0.0.1:${cdp}/json/list`, { signal: AbortSignal.timeout(3000) });
    return await r.json();
  } catch {
    return null;
  }
}

if (args.includes('--quit')) {
  await quit();
  console.log(`quit ${area}`);
  process.exit(0);
}

if (await cdpUp()) {
  console.error(`CDP port ${cdp} is busy (another test copy running?). Quit it first: node scripts/ui-test/launch.mjs <area> --quit --cdp ${cdp}`);
  process.exit(1);
}

if (REAL_MODE) {
  const t = spawnSync('tasklist', ['/FI', 'IMAGENAME eq CreativeTool.exe'], { encoding: 'utf8' });
  if (/CreativeTool\.exe/i.test(t.stdout || '')) {
    console.error('The installed app (CreativeTool.exe) is running on the same data: quit it first.');
    process.exit(1);
  }
  mkdirSync(base, { recursive: true });
}
if (!REAL_MODE && args.includes('--fresh') && existsSync(base)) {
  await quit();
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 });
}
if (!REAL_MODE && !existsSync(data)) {
  mkdirSync(path.join(data, 'browser'), { recursive: true });
  mkdirSync(user, { recursive: true });
  const STATIC = ['vault.key', 'api-keys.json', 'proxies.json', 'app-settings.json', 'account-settings.json', 'auto-fix-settings.json'];
  for (const f of STATIC) {
    const from = path.join(REAL, 'browser', f);
    if (existsSync(from)) cpSync(from, path.join(data, 'browser', f));
  }
  // Last env layer (desktop/main.ts childEnv): blank the license-server admin values the
  // project .env.local carries, so Settings › Licenses can never touch real customers' keys.
  writeFileSync(path.join(data, '.env.local'), 'LICENSE_ADMIN_URL=\nLICENSE_ADMIN_TOKEN=\n');
  console.log(`new test data in ${data} (static account files copied)`);
  // --from-real: start from the newest dump of the real database and a copy of its generated
  // files (desktop/main.ts imports them once, before migrating). Then add the test owner:
  // npx tsx scripts/ui-test/add-owner.ts <area>.
  if (args.includes('--from-real')) {
    const dir = path.join(REAL, 'backup');
    const dumps = readdirSync(dir).filter((f) => f.endsWith('.dump')).map((f) => path.join(dir, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (!dumps.length) throw new Error(`no .dump in ${dir}`);
    env.CT_IMPORT_DUMP = dumps[0];
    env.CT_IMPORT_GENERATED = path.join(REAL, 'generated');
    console.log(`importing ${dumps[0]} and ${env.CT_IMPORT_GENERATED} (read only)`);
  }
}

const out = openSync(path.join(base, 'desktop.out'), 'a');
const child = spawn(process.execPath, ['desktop/run.mjs', `--remote-debugging-port=${cdp}`], {
  env, detached: true, stdio: ['ignore', out, out], windowsHide: false,
});
child.unref();

// Wait for the app page (not the splash) to show up.
const until = Date.now() + 240000;
while (Date.now() < until) {
  const list = await cdpUp();
  const page = list?.find((t) => t.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url));
  if (page) {
    console.log(`ready: ${area} at ${new URL(page.url).origin} (cdp ${cdp}); logs ${path.join(data, 'logs')} and ${path.join(base, 'desktop.out')}`);
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 2000));
}
console.error(`not ready after 4 minutes; see ${path.join(base, 'desktop.out')} and ${path.join(data, 'logs')}`);
process.exit(1);
