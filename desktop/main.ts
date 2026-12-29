/**
 * CreativeTool desktop: the Electron main process (built to desktop/dist/main.cjs).
 *   npm run desktop        the app as staff get it (`next start`; run `npm run build` first)
 *   npm run desktop:dev    the same with `next dev`
 *
 * The first start asks how this computer is used (desktop/setup.html):
 *   Host    the team's server: everything below runs here; with "Let staff
 *           computers connect" Next listens on every network (port 3210).
 *   Client  a window onto a Host (or the web/VPS install). Nothing runs here.
 * The answer is kept in <userData>/desktop.json; "Change setup…" in the tray asks again.
 *
 * A Host starts, in order:
 *   1. the embedded Postgres (lib/db/embedded.ts), run in this process;
 *   2. the migrations (migrate.cjs), which dump the database first when something changes;
 *   3. Next on 127.0.0.1;
 *   4. the worker.
 * Steps 2–4 are child processes run by Electron's own Node (ELECTRON_RUN_AS_NODE),
 * so the computer needs no Node install. The window then opens on the app.
 *
 * Closing the window keeps everything running in the tray, because the worker may
 * be making a video. "Quit" in the tray asks first when the worker is busy, then
 * stops the worker, Next and Postgres.
 *
 * New versions: desktop/updates.ts (GitHub Releases → the Host's releases folder → staff).
 *
 * Only the start-up lives here; the app is the same code as the web/VPS install.
 * Everything that differs is environment: DATABASE_URL, APP_DATA_DIR,
 * APP_RESOURCES_DIR, APP_ENV_FILE, PG_BIN, BACKUP_DIR (lib/paths.ts).
 */
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, safeStorage, session, shell, Tray } from 'electron';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statfsSync, statSync, writeFileSync, type WriteStream } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { keychainGet, keychainSet } from '../lib/accounts/keychain';
import { DESKTOP_COOKIE, safeNext, SESSION_COOKIE } from '../lib/auth/access';
import { startEmbeddedDb, type EmbeddedDb } from '../lib/db/embedded';
import { checkForUpdates, initUpdates, installUpdate, mirrorGitHub, mirrorLicensed, onRestartForUpdate, updateReady } from './updates';
import {
  activate,
  currentLease,
  deviceId,
  graceDaysLeft,
  initLicense,
  keepRenewing,
  LEASE_DAYS_OFFLINE,
  licenseRequired,
  licenseServer,
  licenseState,
  renew,
  type LicenseStore,
} from './license';

const DEV = process.argv.includes('--dev');
const FIRST_PORT = 3210;
/** Where GitHub Actions puts the installers (desktop/updates.ts). */
const RELEASES_REPO = process.env.CT_RELEASES_REPO?.trim() || 'thanhthinhmai/neb-creative-tool';
const UPDATE_EVERY_MS = 4 * 60 * 60_000;

// Before anything reads it: the folder name of the app's own settings (window, cookies).
app.setName('CreativeTool');
// CT_USER_DATA: a separate setup (tests; a second copy side by side, e.g. a client next to a host).
app.setPath('userData', process.env.CT_USER_DATA?.trim() || path.join(app.getPath('appData'), 'CreativeTool'));
// macOS: Chromium keeps the window's cookie key in the Keychain, trusted by the
// app's signature. An ad-hoc signature changes with every version, so macOS
// would ask for the Keychain password after each update. The window only holds
// the app's sign-in cookie; the secrets go through lib/accounts/keychain.ts.
if (process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain');
// English pages with day-first dates and 24-hour times: date and time inputs follow the window's
// locale, and an en-US one shows mm/dd/yyyy with AM/PM. CT_LANG picks another.
app.commandLine.appendSwitch('lang', process.env.CT_LANG?.trim() || 'en-GB');

/** The app's code and tools: the project folder here, resources/app once packaged. */
const resources = app.isPackaged ? path.join(process.resourcesPath, 'app') : path.resolve(__dirname, '..', '..');
const dist = path.join(resources, 'desktop', 'dist');
/** Tools fetched for this OS by `npm run desktop:vendor` (pg_dump, Real-ESRGAN). */
const vendor = app.isPackaged ? path.join(process.resourcesPath, 'vendor') : path.join(resources, 'desktop', 'vendor', `${process.platform}-${process.arch}`);

// ---------------------------------------------------------------- data folder

interface DesktopConfig extends LicenseStore {
  /** The license key (desktop/license.ts), kept like githubToken. */
  licenseKey?: string;
  mode?: 'host' | 'client';
  dataDir?: string;
  /** Host: staff computers may connect (Next on every network, fixed port). */
  lan?: boolean;
  /** Client: the server's address. */
  serverUrl?: string;
  /** Host: a GitHub token that can read the releases. Windows: encrypted with safeStorage (DPAPI); macOS: "keychain", the token is in the Keychain. */
  githubToken?: string;
  trayHintShown?: boolean;
}
const configFile = () => path.join(app.getPath('userData'), 'desktop.json');

/** The last settings read or written whole, for when the file can't be read for a moment. */
let configCache: DesktopConfig | null = null;

function parseConfig(file: string): DesktopConfig {
  const c = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error(`${file} is not a settings object`);
  return c as DesktopConfig;
}

/**
 * Only a missing file means "no settings yet". A file that can't be read or parsed (locked by
 * another program, caught half-written) falls back to the last good copy: answering {} there
 * made the next writeConfig save a near-empty file, losing the setup and the license lease.
 */
function readConfig(): DesktopConfig {
  const file = configFile();
  try {
    configCache = parseConfig(file);
    return { ...configCache };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    if (!configCache) {
      try {
        configCache = parseConfig(`${file}.bak`);
      } catch {
        /* no good copy */
      }
    }
    console.error(`desktop.json unreadable (${(e as Error).message}); ${configCache ? 'using the last good copy' : 'no good copy'}`);
    return { ...(configCache ?? {}) };
  }
}

/** Whole-file swap (write a temp file, then rename), so a reader never sees half a file. */
function writeConfig(patch: Partial<DesktopConfig>) {
  const file = configFile();
  mkdirSync(path.dirname(file), { recursive: true });
  const next = { ...readConfig(), ...patch };
  const text = JSON.stringify(next, null, 2);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text);
  let moved = false;
  for (let i = 0; i < 5 && !moved; i++) {
    try {
      renameSync(tmp, file);
      moved = true;
    } catch {
      // Windows: antivirus or an indexer may hold the file for a moment.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  if (!moved) writeFileSync(file, text);
  configCache = next;
  try {
    writeFileSync(`${file}.bak`, text);
  } catch {
    /* the backup is only a fallback */
  }
}

const TOKEN_SERVICE = 'CreativeTool update token';
const LICENSE_SERVICE = 'CreativeTool license';

/** A secret in desktop.json: encrypted with safeStorage (Windows DPAPI), or "keychain" (macOS Keychain). */
function readSecret(field: 'githubToken' | 'licenseKey', service: string, account: string): string | null {
  const enc = readConfig()[field];
  if (enc === 'keychain') {
    try {
      return keychainGet(service, account);
    } catch {
      return null;
    }
  }
  if (!enc || !safeStorage.isEncryptionAvailable()) return null;
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'));
  } catch {
    return null;
  }
}

function saveSecret(field: 'githubToken' | 'licenseKey', service: string, account: string, value: string) {
  if (process.platform === 'darwin') {
    keychainSet(service, account, value);
    return writeConfig({ [field]: 'keychain' });
  }
  if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot keep it encrypted.');
  writeConfig({ [field]: safeStorage.encryptString(value).toString('base64') });
}

const githubToken = () => readSecret('githubToken', TOKEN_SERVICE, 'github');
const saveGithubToken = (token: string) => saveSecret('githubToken', TOKEN_SERVICE, 'github', token);

const defaultDataDir = () => path.join(app.getPath('userData'), 'data');

/** Videos, database, logins: CT_DATA_DIR, else the saved choice, else a folder next to the app's settings. */
function dataDir(): string {
  const dir = process.env.CT_DATA_DIR?.trim() || readConfig().dataDir || defaultDataDir();
  mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------------------------------------------------------------- logs

const logs = new Map<string, WriteStream>();

/**
 * <data>/logs/<name>.log, renamed to .1 at start when over 10 MB. Before the
 * data folder is known (the license check, the setup): <userData>/logs.
 */
function logTo(name: string): WriteStream {
  const dir = path.join(DATA || app.getPath('userData'), 'logs');
  const file = path.join(dir, `${name}.log`);
  let s = logs.get(file);
  if (s) return s;
  mkdirSync(dir, { recursive: true });
  try {
    if (statSync(file).size > 10 * 1024 * 1024) renameSync(file, `${file}.1`);
  } catch {
    /* no log yet */
  }
  s = createWriteStream(file, { flags: 'a' });
  logs.set(file, s);
  return s;
}

function log(name: string, line: string) {
  logTo(name).write(`${new Date().toISOString()} ${line}\n`);
}

// ---------------------------------------------------------------- environment

function readEnvFile(file: string): Record<string, string> {
  try {
    return parseEnv(readFileSync(file, 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}

/** pg_dump / pg_restore for backups: the shipped ones, else PG_BIN, else `npm run pgtools:setup`'s folder. */
function pgBin(): string | null {
  const setup =
    process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'creative-tool', 'pgtools')
      : path.join(os.homedir(), '.creative-tool', 'pgtools');
  const candidates = [path.join(vendor, 'pgtools'), path.join(vendor, 'pgtools', 'bin'), process.env.PG_BIN?.trim(), setup, path.join(setup, 'bin')];
  const exe = process.platform === 'win32' ? 'pg_dump.exe' : 'pg_dump';
  return candidates.find((d) => d && existsSync(path.join(d, exe))) ?? null;
}

/** Real-ESRGAN: the shipped one; without it lib/paths.ts falls back to <data>/upscaler. */
function upscaler(): Record<string, string> {
  const dir = path.join(vendor, 'upscaler');
  return existsSync(dir) ? { UPSCALER_DIR: dir } : {};
}

/**
 * What every child process gets. Lowest to highest: this process's env, the
 * project's .env.local (development only), <data>/.env.local (the app's General
 * settings write there), then the desktop's own values. Next loads .env files
 * itself, but never over a variable that is already set, so Next and the worker
 * see the same values.
 */
function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const envFile = path.join(DATA, '.env.local');
  const bin = pgBin();
  return {
    // Links in webhook events (lib/webhooks publicUrl) when none is set: this app, not localhost:3000.
    ...(url ? { APP_URL: url } : {}),
    // Share links when no public URL is set (lib/webhooks shareBaseUrl): the address staff can open.
    ...(lanUrl ? { CT_LAN_URL: lanUrl } : {}),
    ...process.env,
    ...(app.isPackaged ? {} : readEnvFile(path.join(resources, '.env.local'))),
    ...readEnvFile(envFile),
    ELECTRON_RUN_AS_NODE: '1',
    DATABASE_URL: db!.url,
    APP_DATA_DIR: DATA,
    APP_RESOURCES_DIR: resources,
    APP_ENV_FILE: envFile,
    // Values from the project's .env.local are file values too (lib/settings/general.ts envLocal).
    ...(app.isPackaged ? {} : { APP_ENV_BASE: path.join(resources, '.env.local') }),
    BACKUP_DIR: path.join(DATA, 'backup'),
    ...(bin ? { PG_BIN: bin } : {}),
    ...upscaler(),
    ...(BROWSER_DIR ? { BROWSER_PROFILES_DIR: BROWSER_DIR } : {}),
    // Next checks the license too (lib/license/gate.ts).
    ...(licenseRequired() ? { CT_LICENSE_GATE: gateFile() } : {}),
    // Start / last frames for Seedvis go to the license server, signed with the lease (lib/frameHost.ts).
    ...(licenseRequired() ? { CT_FRAME_HOST: licenseServer() } : {}),
    ...extra,
  };
}

// ---------------------------------------------------------------- child processes

interface Child {
  name: string;
  proc: ChildProcess;
  exited: Promise<number | null>;
}

const children = new Map<string, Child>();
const pidsFile = () => path.join(DATA, 'desktop-pids.json');

function savePids() {
  const pids: Record<string, number> = { main: process.pid };
  for (const c of children.values()) if (c.proc.pid) pids[c.name] = c.proc.pid;
  writeFileSync(pidsFile(), JSON.stringify(pids));
}

/** Runs a script with Electron's Node, output into <data>/logs/<name>.log. */
function run(name: string, args: string[], opts: { ipc?: boolean; env?: Record<string, string> } = {}): Child {
  const proc = spawn(process.execPath, args, {
    cwd: resources,
    env: childEnv(opts.env),
    stdio: ['ignore', 'pipe', 'pipe', ...(opts.ipc ? (['ipc'] as const) : [])],
    windowsHide: true,
    // Its own process group on macOS, so the whole tree can be stopped at once.
    detached: process.platform !== 'win32',
  });
  const out = logTo(name);
  proc.stdout?.pipe(out, { end: false });
  proc.stderr?.pipe(out, { end: false });
  const exited = new Promise<number | null>((resolve) => proc.once('exit', (code) => resolve(code)));
  const child = { name, proc, exited };
  children.set(name, child);
  savePids();
  void exited.then((code) => {
    log(name, `exited (${code})`);
    if (children.get(name) === child) children.delete(name);
  });
  return child;
}

/** Stops a process and everything it started. */
function killTree(pid: number) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
  else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The program a pid runs, so a reused pid is never mistaken for ours. */
function imageOf(pid: number): string | null {
  const r =
    process.platform === 'win32'
      ? spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
      : spawnSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' });
  const out = (r.stdout ?? '').trim();
  if (!out || out.startsWith('INFO:')) return null;
  return process.platform === 'win32' ? out.split('","')[0].replace(/^"/, '') : path.basename(out);
}

/**
 * Next and the worker from a run that did not stop them (the app was killed, or
 * crashed). A leftover worker would go on taking jobs with the old code.
 */
function stopLeftovers() {
  let pids: Record<string, number>;
  try {
    pids = JSON.parse(readFileSync(pidsFile(), 'utf8'));
  } catch {
    return;
  }
  if (pids.main && pids.main !== process.pid && alive(pids.main)) return; // still running (another data folder's lock)
  const exe = path.basename(process.execPath).toLowerCase();
  for (const [name, pid] of Object.entries(pids)) {
    if (name === 'main' || !alive(pid) || imageOf(pid)?.toLowerCase() !== exe) continue;
    log('desktop', `stopping ${name} left running (pid ${pid})`);
    killTree(pid);
  }
}

// ---------------------------------------------------------------- start

let DATA = '';
/** Set when the data folder is on a drive macOS does not write natively (foreignVolume). */
let DB_DIR = '';
let BROWSER_DIR = '';
let db: EmbeddedDb | null = null;
let url = '';
/** Host with staff access: this computer's first office-network address (share links are built on it). */
let lanUrl = '';
let win: BrowserWindow | null = null;
let splash: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let restarts: number[] = [];

function freePort(from: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const tryPort = (p: number) => {
      if (p > from + 50) return reject(new Error(`No free port from ${from}.`));
      const srv = net.createServer();
      srv.once('error', () => tryPort(p + 1));
      srv.once('listening', () => srv.close(() => free(p, '0.0.0.0').then((ok) => (ok ? resolve(p) : tryPort(p + 1)))));
      srv.listen(p, '127.0.0.1');
    };
    // Windows lets 127.0.0.1:<port> be taken while another program listens on 0.0.0.0:<port>
    // (another CreativeTool with staff access): that one would get the requests.
    const free = (p: number, host: string) =>
      new Promise<boolean>((done) => {
        const srv = net.createServer();
        srv.once('error', () => done(false));
        srv.once('listening', () => srv.close(() => done(true)));
        srv.listen(p, host);
      });
    tryPort(from);
  });
}

function step(text: string) {
  log('desktop', text);
  splash?.webContents.executeJavaScript(`window.step && window.step(${JSON.stringify(text)})`).catch(() => {});
}

function icon() {
  return nativeImage.createFromPath(path.join(resources, 'desktop', 'assets', 'icon.png'));
}

function showSplash() {
  splash = new BrowserWindow({ width: 420, height: 260, frame: false, resizable: false, show: false, icon: icon() });
  splash.once('ready-to-show', () => splash?.show());
  void splash.loadFile(path.join(resources, 'desktop', 'splash.html'));
}

async function startDb() {
  step('Starting the database');
  db = await startEmbeddedDb({ dir: DB_DIR || path.join(DATA, 'db'), log: (l) => log('db', l) });
  log('desktop', `database on 127.0.0.1:${db.port}`);
}

async function migrate() {
  step('Updating the database');
  const c = run('migrate', [path.join(dist, 'migrate.cjs')]);
  const code = await c.exited;
  if (code !== 0) throw new Error(`The database update failed (logs/migrate.log). Nothing was changed after the backup.`);
}

/**
 * Sign-in by license: on the server computer a valid key is enough. A new secret at
 * each start, known to this process and the app server only (never the worker), signs
 * this app's window in as the owner (lib/auth/desktop.ts). Other computers sign in.
 */
const LOGIN_SECRET = randomBytes(32).toString('hex');

async function askSignIn(body: object, cookie?: string): Promise<Response | null> {
  // A client, a build without licenses, days of grace without a key: the sign-in page as before.
  if (!db || !licenseRequired() || locked || !licenseState().ok) return null;
  try {
    const r = await fetch(`${url}/api/auth/desktop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ct-desktop': LOGIN_SECRET, 'user-agent': `CreativeTool desktop ${app.getVersion()}`, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (r.ok) return r;
    log('desktop', `sign-in by license: the app answered ${r.status}`);
  } catch (e) {
    log('desktop', `sign-in by license failed: ${e instanceof Error ? e.message : e}`);
  }
  return null;
}

/** The window's own session, put in its cookies; an owner's session already there is kept. */
async function signInWindow(): Promise<boolean> {
  const jar = session.defaultSession.cookies;
  const [had] = await jar.get({ url, name: SESSION_COOKIE }).catch(() => []);
  const r = await askSignIn({}, had ? `${SESSION_COOKIE}=${had.value}` : undefined);
  if (!r) {
    await jar.remove(url, DESKTOP_COOKIE).catch(() => {});
    return false;
  }
  const token = r.headers.getSetCookie().map((c) => new RegExp(`^${SESSION_COOKIE}=([^;]+)`).exec(c)?.[1]).find(Boolean);
  const days30 = Date.now() / 1000 + 30 * 86_400;
  if (token) await jar.set({ url, name: SESSION_COOKIE, value: token, httpOnly: true, sameSite: 'lax', path: '/', expirationDate: days30 });
  await jar.set({ url, name: DESKTOP_COOKIE, value: '1', sameSite: 'lax', path: '/' });
  log('desktop', 'sign-in by license: ok');
  return true;
}

/** The window landed on the sign-in page (its session ended while open): in again, at most once in 10 seconds. */
let signedInAt = 0;
async function backIn(to: string) {
  const at = new URL(to);
  if (!sameOrigin(to, url) || at.pathname !== '/login' || Date.now() - signedInAt < 10_000) return;
  signedInAt = Date.now();
  if (await signInWindow()) await win?.loadURL(new URL(safeNext(at.searchParams.get('next')), url).href).catch(() => {});
}

/** Tray › Open in browser: on the server computer, signed in through a one-time link. */
async function openInBrowser() {
  const r = await askSignIn({ ticket: true });
  const ticket = r ? ((await r.json().catch(() => null)) as { ticket?: string } | null)?.ticket : null;
  await shell.openExternal(ticket ? `${url}/api/auth/desktop?ticket=${ticket}` : url);
}

function startNext(port: number, host: string) {
  const nextBin = path.join(resources, 'node_modules', 'next', 'dist', 'bin', 'next');
  run('next', [nextBin, DEV ? 'dev' : 'start', '-H', host, '-p', String(port)], { env: { CT_DESKTOP_LOGIN: licenseRequired() ? LOGIN_SECRET : '' } });
}

/** The import chosen in the setup window: the old web install's database, accounts and files. */
interface ImportChoice {
  dump?: string;
  accounts?: string;
  accountsPassword?: string;
  generated?: string;
}

async function importOld(choice: ImportChoice) {
  if (!choice.dump && !choice.accounts && !choice.generated) return;
  step('Bringing in your data (this can take a while)');
  const c = run('import', [path.join(dist, 'import.cjs')], {
    env: {
      IMPORT_DUMP: choice.dump ?? '',
      IMPORT_ACCOUNTS: choice.accounts ?? '',
      IMPORT_ACCOUNTS_PASSWORD: choice.accountsPassword ?? '',
      IMPORT_GENERATED: choice.generated ?? '',
    },
  });
  let errors = '';
  c.proc.stderr?.on('data', (d) => (errors += String(d)));
  if ((await c.exited) !== 0) {
    const lines = errors
      .split('\n')
      .filter((l) => l.startsWith('import failed:'))
      .map((l) => l.replace('import failed: ', '• '));
    dialog.showMessageBoxSync({
      type: 'warning',
      title: 'Creative Flow',
      message: 'Part of the data could not be brought in.',
      detail: `${lines.join('\n') || 'See logs/import.log.'}\n\nThe app starts with what was brought in. Try again later from Settings › Backup (database) and Account › Backup (accounts).`,
    });
  }
}

/** This computer's addresses on the office network / Tailscale, for staff to type. */
function lanAddresses(): string[] {
  const out: string[] = [];
  // Virtual adapters (WSL / Hyper-V, VirtualBox, VMware, Docker) are not reachable by staff; Tailscale is kept.
  const virtual = /^(vEthernet|VirtualBox|VMware|docker|br-|veth|vboxnet|vmnet|utun|awdl|llw|bridge)/i;
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (virtual.test(name)) continue;
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

/** "192.168.1.20" → "http://192.168.1.20:3210"; a full address is kept as typed. */
function normalizeServer(raw: string): string {
  let s = raw.trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  const u = new URL(s);
  if (!u.port && u.protocol === 'http:' && /^[\d.]+$/.test(u.hostname)) u.port = String(FIRST_PORT);
  return u.origin;
}

async function testServer(raw: string): Promise<{ ok: boolean; url: string; error?: string }> {
  let target = '';
  try {
    target = normalizeServer(raw);
    if (!target) return { ok: false, url: '', error: 'Type the server address.' };
    const r = await fetch(`${target}/api/health`, { signal: AbortSignal.timeout(6000) });
    const j = (await r.json().catch(() => null)) as { ok?: boolean } | null;
    if (r.ok && j?.ok) return { ok: true, url: target };
    return { ok: false, url: target, error: j ? 'The server answered, but its database is down.' : 'That address is not a Creative Flow server.' };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!target) return { ok: false, url: '', error: `"${raw.trim()}" is not an address. Type it like 192.168.1.20 or http://192.168.1.20:3210.` };
    return { ok: false, url: target, error: `No answer from ${target || raw}. Is the server on, and on the same network? (${msg})` };
  }
}

function freeGB(dir: string): number | null {
  let d = dir;
  while (d && !existsSync(d)) {
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  try {
    const s = statfsSync(d);
    return Math.round((s.bavail * s.bsize) / 1e9);
  } catch {
    return null;
  }
}

/**
 * macOS: the file system of the volume holding `dir` when macOS does not write
 * it natively (exFAT, FAT, NTFS — most USB drives), else null. On those macOS
 * puts a "._name" file beside every file it writes; Postgres trips over them
 * when it makes its database ("could not create file base/4/._1255: File
 * exists"), and Chrome profiles fare no better.
 */
function foreignVolume(dir: string): string | null {
  if (process.platform !== 'darwin') return null;
  let real = dir;
  while (real && !existsSync(real)) real = path.dirname(real);
  try {
    real = realpathSync(real);
  } catch {
    return null;
  }
  const out = spawnSync('mount', [], { encoding: 'utf8' }).stdout ?? '';
  let best = '';
  let type = '';
  for (const line of out.split('\n')) {
    // "/dev/disk4s1 on /Volumes/Quangph2 (exfat, local, nodev, nosuid, noowners)"
    const m = /^.+? on (.+) \(([^,)]+)/.exec(line);
    if (!m) continue;
    const mp = m[1];
    const inside = real === mp || real.startsWith(mp === '/' ? '/' : `${mp}/`);
    if (inside && mp.length > best.length) {
      best = mp;
      type = m[2].trim();
    }
  }
  return type && !/^(apfs|hfs)$/i.test(type) ? type : null;
}

/** On such a volume the database and the browser profiles live on this Mac; videos stay on the chosen drive. */
const localDir = () => path.join(app.getPath('userData'), 'local');

type SetupChoice = { mode: 'host'; dataDir: string; lan: boolean; githubToken?: string; import?: ImportChoice } | { mode: 'client'; serverUrl: string };

/** The setup window; resolves with what was chosen (closing it quits). */
function runSetup(): Promise<SetupChoice> {
  return new Promise((resolve) => {
    const cfg = readConfig();
    const w = new BrowserWindow({
      width: 700,
      height: 780,
      icon: icon(),
      title: 'Set up Creative Flow',
      autoHideMenuBar: true,
      webPreferences: { preload: path.join(dist, 'preload.cjs') },
    });
    let done = false;
    const names = ['setup:info', 'setup:folder', 'setup:file', 'setup:test', 'setup:finish'];
    ipcMain.handle('setup:info', (_e, dir?: string) => ({
      mode: cfg.mode ?? null,
      dataDir: cfg.dataDir ?? defaultDataDir(),
      lan: cfg.lan ?? true,
      serverUrl: cfg.serverUrl ?? '',
      hasToken: Boolean(cfg.githubToken),
      licensed: licenseRequired(),
      freeGB: freeGB(dir || cfg.dataDir || defaultDataDir()),
      foreign: foreignVolume(dir || cfg.dataDir || defaultDataDir()),
    }));
    ipcMain.handle('setup:folder', async (_e, current?: string) => {
      const r = await dialog.showOpenDialog(w, { defaultPath: current || undefined, properties: ['openDirectory', 'createDirectory'] });
      return r.canceled ? null : r.filePaths[0];
    });
    ipcMain.handle('setup:file', async (_e, kind: 'dump' | 'accounts') => {
      const r = await dialog.showOpenDialog(w, {
        properties: ['openFile'],
        filters: kind === 'dump' ? [{ name: 'Database backup', extensions: ['dump'] }] : [{ name: 'Accounts backup', extensions: ['ctbackup', 'json'] }],
      });
      return r.canceled ? null : r.filePaths[0];
    });
    ipcMain.handle('setup:test', (_e, raw: string) => testServer(raw));
    ipcMain.handle('setup:finish', (_e, choice: SetupChoice) => {
      if (choice.mode === 'host' && !choice.dataDir) return { error: 'Choose a data folder.' };
      if (choice.mode === 'client' && !choice.serverUrl) return { error: 'Test the address first.' };
      done = true;
      for (const n of names) ipcMain.removeHandler(n);
      w.close();
      resolve(choice);
      return { ok: true };
    });
    w.on('closed', () => {
      if (!done) app.exit(0);
    });
    void w.loadFile(path.join(resources, 'desktop', 'setup.html'));
  });
}

/** The worker, started again when it stops on its own (at most 3 times a minute). */
function startWorker() {
  const c = run('worker', [path.join(dist, 'worker.cjs')], { ipc: true });
  void c.exited.then((code) => {
    if (quitting || locked) return;
    const now = Date.now();
    restarts = [...restarts.filter((t) => now - t < 60_000), now];
    if (restarts.length > 3) {
      dialog.showErrorBox('Creative Flow', `The worker keeps stopping (exit ${code}). Videos are not being made.\nSee logs/worker.log, then quit and open the app again.`);
      return;
    }
    log('desktop', `worker stopped (${code}), starting it again`);
    setTimeout(startWorker, 3000);
  });
}

async function waitForApp(timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (!children.has('next')) throw new Error('The app server stopped while starting (logs/next.log).');
    const ok = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5000) })
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('The app did not answer in time (logs/next.log).');
}

const META_LOGIN_FRAME = 'meta-login';

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/**
 * Facebook's sign-in window: once it is sent back to the app (Facebook's answer went to
 * /api/channels/meta/callback, which forwards to Settings), it closes and the main window
 * opens that page, where the app's own sign-in is.
 */
function watchMetaLogin(child: BrowserWindow) {
  const back = (e: Electron.Event, to: string) => {
    if (!sameOrigin(to, url)) return;
    if (new URL(to).pathname.startsWith('/api/channels/meta/')) return;
    e.preventDefault();
    child.close();
    void win?.loadURL(to);
    win?.focus();
  };
  child.webContents.on('will-redirect', back);
  child.webContents.on('will-navigate', back);
  // A link Facebook opens in yet another window goes to the browser.
  child.webContents.setWindowOpenHandler(({ url: to }) => {
    void shell.openExternal(to);
    return { action: 'deny' };
  });
}

/** Facebook pages opened in the main window by 0.2.34's Connect left a Facebook sign-in there: remove it. */
async function forgetFacebookInMainWindow() {
  const jar = session.defaultSession.cookies;
  const all = await jar.get({}).catch(() => []);
  for (const c of all) {
    const domain = (c.domain ?? '').replace(/^\./, '');
    if (!/(^|\.)(facebook\.com|instagram\.com|messenger\.com|fbcdn\.net)$/.test(domain)) continue;
    await jar.remove(`http${c.secure ? 's' : ''}://${domain}${c.path ?? '/'}`, c.name).catch(() => {});
  }
  await session.defaultSession.clearStorageData({ origin: 'https://www.facebook.com' }).catch(() => {});
}

function showWindow() {
  if (locked) return showLockWindow(licenseState().reason ?? 'The license stopped.');
  if (!win) {
    win = new BrowserWindow({ width: 1440, height: 900, minWidth: 1024, minHeight: 640, show: false, icon: icon(), title: 'Creative Flow', autoHideMenuBar: true });
    win.once('ready-to-show', () => {
      win?.show();
      splash?.close();
      splash = null;
    });
    // Links to other sites open in the browser; the app's own stay in the window.
    win.webContents.setWindowOpenHandler(({ url: to, frameName }) => {
      // Connecting our Instagram and Facebook channels (Settings › Meta app): Facebook's sign-in in a
      // small window of its own, with a session that is never saved, so no Facebook sign-in stays in the app.
      if (frameName === META_LOGIN_FRAME) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: { parent: win ?? undefined, width: 640, height: 780, autoHideMenuBar: true, title: 'Connect with Facebook', webPreferences: { partition: META_LOGIN_FRAME } },
        };
      }
      if (to.startsWith(url)) return { action: 'allow' };
      void shell.openExternal(to);
      return { action: 'deny' };
    });
    win.webContents.on('did-create-window', (child, { frameName }) => {
      if (frameName === META_LOGIN_FRAME) watchMetaLogin(child);
    });
    // The window shows the app only: a link to another site opens in the browser, never in here.
    win.webContents.on('will-navigate', (e, to) => {
      if (sameOrigin(to, url)) return;
      e.preventDefault();
      void shell.openExternal(to);
    });
    win.on('close', (e) => {
      if (quitting) return;
      if (!db) return void quit(); // a client keeps nothing running
      e.preventDefault();
      win?.hide();
      if (process.platform === 'win32' && !readConfig().trayHintShown) {
        tray?.displayBalloon({ title: 'Creative Flow is still running', content: 'Videos keep being made. Quit from this icon.' });
        writeConfig({ trayHintShown: true });
      }
    });
    win.webContents.on('did-navigate', (_e, to) => void backIn(to));
    win.webContents.on('did-navigate-in-page', (_e, to) => void backIn(to));
    void forgetFacebookInMainWindow()
      .then(signInWindow)
      .catch((e) => log('desktop', `sign-in by license failed: ${e instanceof Error ? e.message : e}`))
      .finally(() => void win?.loadURL(url));
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Asks, then quits and opens the setup window again. */
async function changeSetup() {
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: 'Creative Flow',
    message: 'Change how this computer is used?',
    detail: 'The app closes and the setup window opens. Nothing is deleted: the data folder stays as it is.',
    buttons: ['Change setup', 'Cancel'],
    cancelId: 1,
  });
  if (response !== 0) return;
  writeConfig({ mode: undefined });
  relaunch = true;
  await quit();
}

let trayStaff: string[] = [];

function buildTray(staff: string[]) {
  trayStaff = staff;
  if (!tray) {
    // macOS: a template image (black + transparent) that the menu bar tints for light and dark.
    tray = new Tray(
      process.platform === 'darwin'
        ? nativeImage.createFromPath(path.join(resources, 'desktop', 'assets', 'trayTemplate.png'))
        : icon().resize({ width: 16, height: 16 }),
    );
    tray.setToolTip('Creative Flow');
    tray.on('click', showWindow);
  }
  const items: Electron.MenuItemConstructorOptions[] = [];
  const next = updateReady();
  if (next) items.push({ label: `Restart to update to ${next}`, click: () => restartToUpdate() }, { type: 'separator' });
  if (licenseRequired()) {
    const s = licenseState();
    items.push({ label: locked ? 'Locked: enter a license key…' : s.ok ? `License: ${s.label}…` : 'License…', click: () => void manageLicense() }, { type: 'separator' });
  }
  items.push({ label: 'Open Creative Flow', click: showWindow }, { label: 'Open in browser', click: () => void openInBrowser() });
  if (db) {
    if (trayStaff.length) {
      items.push({ label: `Copy address for staff (${trayStaff[0]})`, click: () => clipboard.writeText(trayStaff[0]) });
      for (const other of trayStaff.slice(1)) items.push({ label: `   or ${other}`, click: () => clipboard.writeText(other) });
    }
    items.push(
      { type: 'separator' },
      { label: 'Data folder', click: () => void shell.openPath(DATA) },
      { label: 'Logs', click: () => void shell.openPath(path.join(DATA, 'logs')) },
    );
  }
  const updates: Electron.MenuItemConstructorOptions[] = [
    { label: `Version ${app.getVersion()}`, enabled: false },
    { label: 'Check for updates', click: () => void updateNow(true) },
  ];
  if (db) {
    updates.push({ label: 'Releases folder', click: () => void shell.openPath(releasesFolder()) });
    if (trayStaff.length) updates.push({ label: 'Copy download page for staff', click: () => clipboard.writeText(`${trayStaff[0]}/desktop`) });
  }
  items.push({ type: 'separator' }, { label: 'Updates', submenu: updates });
  items.push({ type: 'separator' }, { label: 'Change setup…', click: () => void changeSetup() }, { label: 'Quit', click: () => void quit() });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

const releasesFolder = () => {
  const dir = path.join(DATA, 'releases');
  mkdirSync(dir, { recursive: true });
  return dir;
};

function restartToUpdate() {
  restartForUpdate = true;
  void quit().finally(() => {
    restartForUpdate = false; // "Cancel" at the busy question
  });
}

let updateTimer: NodeJS.Timeout | null = null;
let mirrorError = '';

/** The Host first copies the newest GitHub release into its folder, then every app checks its source. */
/** The copy from GitHub under way: one at a time (two would write the same files). */
let mirroring: Promise<void> | null = null;

async function mirror(source: { lease: string } | { token: string }) {
  try {
    const say = (l: string) => log('desktop', l);
    const tag =
      'lease' in source ? await mirrorLicensed(licenseServer(), source.lease, releasesFolder(), say) : await mirrorGitHub(RELEASES_REPO, source.token, releasesFolder(), say);
    log('desktop', `update: releases folder has ${tag}`);
    mirrorError = '';
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg !== mirrorError) log('desktop', `update: copy of the new version failed: ${msg}`);
    mirrorError = msg;
  }
}

async function updateNow(manual: boolean) {
  // Licensed builds: new versions through the license server, with the lease; else GitHub with the owner's token.
  const lease = db && licenseRequired() && !locked ? currentLease() : null;
  const token = db && !licenseRequired() ? githubToken() : null;
  const source = lease ? { lease } : token ? { token } : null;
  if (source) {
    const from = lease ? 'the license server' : 'GitHub';
    if (manual && mirroring) info(`Getting the new version from ${from}.`, 'It is already downloading. You are told when it is ready to install.');
    mirroring ??= mirror(source).finally(() => (mirroring = null));
    await mirroring;
    if (manual && mirrorError) void dialog.showMessageBox({ type: 'warning', title: 'Creative Flow', message: `Could not get the new version from ${from}.`, detail: mirrorError });
  }
  await checkForUpdates(manual);
}

const info = (message: string, detail: string) => void dialog.showMessageBox({ type: 'info', title: 'Creative Flow', message, detail });

function startUpdates(source: Parameters<typeof initUpdates>[0]['source']) {
  initUpdates({ source, log: (l) => log('desktop', l), window: () => win, changed: () => buildTray(trayStaff) });
  onRestartForUpdate(restartToUpdate);
  if (updateTimer) return;
  setTimeout(() => void updateNow(false), 30_000);
  updateTimer = setInterval(() => void updateNow(false), UPDATE_EVERY_MS);
}

// ---------------------------------------------------------------- license

const gateFile = () => path.join(DATA, 'license-gate.json');
/** The license stopped while the app ran: the window is hidden, nothing new starts. */
let locked = false;
let licenseWin: BrowserWindow | null = null;
type LicenseMode = 'needed' | 'grace' | 'locked' | 'manage';
type LicenseOutcome = 'activated' | 'later' | 'closed';
let licenseAsk: { mode: LicenseMode; reason?: string; working: boolean; resolve: (o: LicenseOutcome) => void } | null = null;

function setupLicense() {
  initLicense({
    read: () => readConfig(),
    write: (patch) => writeConfig(patch),
    getKey: () => readSecret('licenseKey', LICENSE_SERVICE, 'key'),
    setKey: (key) => (key ? saveSecret('licenseKey', LICENSE_SERVICE, 'key', key) : writeConfig({ licenseKey: undefined })),
    version: app.getVersion(),
    log: (l) => log('desktop', l),
    testing: !app.isPackaged,
  });
  const finish = (o: LicenseOutcome) => {
    const ask = licenseAsk;
    licenseAsk = null;
    const w = licenseWin;
    licenseWin = null;
    if (w && !w.isDestroyed()) w.close();
    ask?.resolve(o);
  };
  ipcMain.handle('license:info', () => ({
    mode: licenseAsk?.mode ?? 'needed',
    reason: licenseAsk?.reason ?? null,
    canLater: licenseAsk?.mode === 'grace' || licenseAsk?.mode === 'manage',
    working: licenseAsk?.working ?? false,
    offlineDays: LEASE_DAYS_OFFLINE,
  }));
  ipcMain.handle('license:activate', async (_e, key: unknown) => {
    const r = await activate(String(key ?? ''));
    if (r.ok) {
      writeGate();
      setTimeout(() => finish('activated'), 600); // "Key accepted" shows for a moment
    }
    return r;
  });
  ipcMain.handle('license:later', () => finish('later'));
  ipcMain.handle('license:quit', () => finish('closed'));
  licenseClosed = () => finish('closed');
}
let licenseClosed: () => void = () => {};

/** The license window; resolves with what was done in it. */
function licenseWindow(mode: LicenseMode, reason?: string, working = false): Promise<LicenseOutcome> {
  if (licenseAsk) licenseClosed(); // one at a time: the newest question wins
  return new Promise((resolve) => {
    licenseAsk = { mode, reason, working, resolve };
    const w = new BrowserWindow({
      width: 560,
      height: 480,
      resizable: false,
      icon: icon(),
      title: 'Creative Flow license',
      autoHideMenuBar: true,
      webPreferences: { preload: path.join(dist, 'preload.cjs') },
    });
    licenseWin = w;
    w.on('closed', () => {
      if (licenseWin === w) licenseClosed();
    });
    void w.loadFile(path.join(resources, 'desktop', 'license.html'));
  });
}

/** What Next's own check reads (lib/license/gate.ts). */
function writeGate() {
  if (!licenseRequired() || !DATA) return;
  const c = readConfig();
  try {
    writeFileSync(
      gateFile(),
      JSON.stringify({
        deviceId: deviceId(),
        lease: c.lease ?? null,
        clock: c.licenseClock ?? 0,
        refused: c.licenseRefused ?? null,
        graceUntil: c.licenseKey ? null : (c.licenseGraceUntil ?? null),
      }),
    );
  } catch (e) {
    log('desktop', `license: gate not written: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * Before anything starts: a valid license, else the license window until one
 * is entered (closing it quits). `existing`: an install from before licensing,
 * which may run without a key for GRACE_DAYS.
 */
async function checkLicenseAtStart(existing: boolean) {
  if (!licenseRequired()) return;
  // Installs without anyone at the screen (CI's smoke test, a mass roll-out): the key from the environment.
  // It is checked with the server like a typed one, so it opens nothing a key would not.
  const fromEnv = process.env.CT_LICENSE_KEY?.trim();
  if (fromEnv && !readSecret('licenseKey', LICENSE_SERVICE, 'key')) {
    const r = await activate(fromEnv);
    log('desktop', `license: key from CT_LICENSE_KEY ${r.ok ? 'accepted' : `refused: ${r.error}`}`);
  }
  if (readSecret('licenseKey', LICENSE_SERVICE, 'key')) {
    const r = await renew(); // offline is fine while the stored lease holds
    log('desktop', `license: at start ${r}`);
  }
  for (;;) {
    const s = licenseState();
    if (s.ok) return void log('desktop', `license: ok, key for ${s.label}`);
    const grace = graceDaysLeft(existing);
    if (grace != null) {
      log('desktop', `license: no key yet, ${grace} days left`);
      await licenseWindow(
        'grace',
        `This computer can run without a key for ${grace} more day${grace === 1 ? '' : 's'}. Enter it now, or later from the tray icon (License…).`,
      );
      return;
    }
    const o = await licenseWindow('needed', s.hasKey ? s.reason : undefined);
    if (o !== 'activated') {
      app.exit(0);
      return new Promise<never>(() => {});
    }
  }
}

/** The license stopped while running: hide the app, let started work finish, stop the rest. */
async function lock(reason: string) {
  writeGate();
  if (locked) return;
  locked = true;
  log('desktop', `license: locked: ${reason}`);
  win?.hide();
  if (tray) buildTray(trayStaff);
  tray?.setToolTip('Creative Flow: locked (license)');
  showLockWindow(reason, (await busyWork()).length > 0);
  if (!db) return;
  // A paid generation cut short is lost: the worker finishes what it started, takes nothing new.
  await stopWorker(6 * 60 * 60_000);
  const next = children.get('next');
  if (next?.proc.pid) killTree(next.proc.pid);
}

/** While locked: the license window, the only way on (a valid key restarts the app) or out. */
function showLockWindow(reason: string, working = false) {
  if (licenseWin) return licenseWin.focus();
  void licenseWindow('locked', reason, working).then((o) => {
    if (o === 'activated') relaunch = true;
    void quit();
  });
}

function startLicenseRenewal() {
  if (!licenseRequired()) return;
  writeGate();
  keepRenewing({
    onChecked: () => {
      writeGate();
      if (tray) buildTray(trayStaff);
    },
    onLocked: (reason) => void lock(reason),
    inGrace: () => graceDaysLeft(true) != null,
  });
}

/** Tray › License…: see the key, or enter another one. */
async function manageLicense() {
  if (locked && licenseWin) return licenseWin.focus();
  const s = licenseState();
  const ends = s.keyEnds ? `, ends ${new Date(s.keyEnds).toLocaleDateString()}` : '';
  const o = await licenseWindow('manage', s.ok ? `Active: key for ${s.label}${ends}.` : s.reason);
  if (o !== 'activated') return;
  writeGate();
  buildTray(trayStaff);
  info('License key accepted.', `Key for ${licenseState().label ?? '?'}.`);
}

async function startHost(importChoice: ImportChoice = {}) {
  const lan = readConfig().lan ?? false;
  DATA = dataDir();
  const foreign = foreignVolume(DATA);
  if (foreign) {
    DB_DIR = path.join(localDir(), 'db');
    BROWSER_DIR = path.join(localDir(), 'browser');
  }
  log('desktop', `start host ${app.getVersion()}${DEV ? ' (dev)' : ''}, data ${DATA}, code ${resources}, staff access ${lan ? 'on' : 'off'}`);
  showSplash();
  if (!DEV && !existsSync(path.join(resources, '.next', 'BUILD_ID'))) throw new Error('The app is not built: run `npm run build` first (or `npm run desktop:dev`).');
  stopLeftovers();
  writeGate();
  if (foreign) log('desktop', `data folder is on ${foreign}: database and sign-ins kept in ${localDir()}, videos in ${DATA}`);
  log('desktop', `tools: pg_dump ${pgBin() ?? 'missing (no backups)'}; Real-ESRGAN ${upscaler().UPSCALER_DIR ?? 'not shipped'}`);
  await startDb();
  await importOld(importChoice);
  await migrate();
  step('Starting the app');
  // Staff type the address, so with staff access the port never moves.
  const port = await freePort(FIRST_PORT);
  if (lan && port !== FIRST_PORT) {
    throw new Error(`Port ${FIRST_PORT} is used by another program, and staff computers connect on it. Close that program, or turn off staff access in Change setup.`);
  }
  url = `http://127.0.0.1:${port}`;
  const staff = lan ? lanAddresses().map((a) => `http://${a}:${port}`) : [];
  lanUrl = staff[0] ?? '';
  startNext(port, lan ? '0.0.0.0' : '127.0.0.1');
  startWorker();
  await waitForApp(DEV ? 180_000 : 90_000);
  if (staff.length) log('desktop', `staff address: ${staff.join(', ')}`);
  buildTray(staff);
  showWindow();
  startUpdates({ kind: 'host', dir: path.join(DATA, 'releases') });
}

async function startClient() {
  DATA = path.join(app.getPath('userData'), 'client');
  mkdirSync(DATA, { recursive: true });
  const server = readConfig().serverUrl ?? '';
  log('desktop', `start client ${app.getVersion()}, server ${server}`);
  showSplash();
  for (;;) {
    step(`Connecting to ${server}`);
    const r = await testServer(server);
    if (r.ok) break;
    splash?.hide();
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'Creative Flow',
      message: 'The team server does not answer.',
      detail: r.error,
      buttons: ['Try again', 'Change server', 'Quit'],
      cancelId: 2,
    });
    if (response === 1) {
      writeConfig({ mode: undefined });
      relaunch = true;
      return void quit();
    }
    if (response === 2) return app.exit(0);
    splash?.show();
  }
  url = server;
  buildTray([]);
  showWindow();
  startUpdates({ kind: 'client', server });
}

async function start() {
  setupLicense();
  let cfg = readConfig();
  let importChoice: ImportChoice = {};
  // The key first: a new install asks for it before the setup; an older one gets GRACE_DAYS.
  await checkLicenseAtStart(Boolean(cfg.mode));
  const forced = process.env.CT_MODE?.trim();
  if (forced === 'host' || forced === 'client') {
    cfg = { ...cfg, mode: forced };
    // Tests only (scripts/ui-test/launch.mjs --from-real): a copy that starts from a dump and
    // a generated folder, as the setup's "Bring in your data" does.
    if (process.env.CT_IMPORT_DUMP?.trim()) importChoice = { dump: process.env.CT_IMPORT_DUMP.trim(), generated: process.env.CT_IMPORT_GENERATED?.trim() || undefined };
  } else if (!cfg.mode) {
    const choice = await runSetup();
    if (choice.mode === 'host') {
      writeConfig({ mode: 'host', dataDir: choice.dataDir === defaultDataDir() ? undefined : choice.dataDir, lan: choice.lan });
      if (choice.githubToken?.trim()) {
        try {
          saveGithubToken(choice.githubToken.trim());
        } catch (e) {
          log('desktop', `update token not kept: ${e instanceof Error ? e.message : e}`);
        }
      }
      importChoice = choice.import ?? {};
    } else writeConfig({ mode: 'client', serverUrl: choice.serverUrl });
    cfg = readConfig();
  }
  try {
    if (cfg.mode === 'client') await startClient();
    else await startHost(importChoice);
    startLicenseRenewal();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    log('desktop', `start failed: ${msg}`);
    splash?.close();
    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: 'Creative Flow',
      message: 'Creative Flow could not start.',
      detail: DATA ? `${msg}\n\nData: ${DATA}` : msg,
      buttons: ['Quit', 'Change setup'],
      cancelId: 0,
    });
    if (response === 1) {
      writeConfig({ mode: undefined });
      relaunch = true;
    }
    quitStarted = true;
    await stopAll();
    if (relaunch) app.relaunch();
    app.exit(1);
  }
}

// ---------------------------------------------------------------- quit

/** What the worker is in the middle of ("run …", "job …"): stopping it now cuts a paid generation short. */
async function busyWork(): Promise<string[]> {
  if (!db) return [];
  const c = new pg.Client({ connectionString: db.url });
  try {
    await c.connect();
    const r = await c.query<{ busy_with: string }>(
      `select busy_with from workers where busy_with is not null and beat_at > now() - interval '2 minutes'`,
    );
    return r.rows.map((x) => x.busy_with);
  } catch {
    return [];
  } finally {
    await c.end().catch(() => {});
  }
}

async function stopWorker(waitMs: number) {
  const w = children.get('worker');
  if (!w) return;
  if (w.proc.connected) w.proc.send('shutdown');
  const done = await Promise.race([w.exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), waitMs))]);
  if (!done && w.proc.pid) killTree(w.proc.pid);
}

async function stopAll(workerWaitMs = 15_000) {
  quitting = true;
  await stopWorker(workerWaitMs);
  for (const c of [...children.values()]) if (c.proc.pid) killTree(c.proc.pid);
  if (db) {
    await db.stop().catch((e) => log('db', `stop failed: ${e instanceof Error ? e.message : e}`));
    db = null;
  }
  try {
    // Quit from the setup window: no data folder yet (the file would land in the working folder).
    if (DATA) writeFileSync(pidsFile(), '{}');
  } catch {
    /* no data folder */
  }
}

let quitStarted = false;
let relaunch = false;
let restartForUpdate = false;
async function quit() {
  if (quitStarted) return;
  let workerWaitMs = 15_000;
  const busy = await busyWork();
  if (busy.length) {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'Creative Flow',
      message: 'The worker is still making something.',
      detail: `${busy.join('\n')}\n\nQuitting now cuts it short: it is marked failed (it can be retried), and what the AI service already charged for is lost. Waiting lets it finish (this can take minutes), then the app quits.`,
      buttons: ['Wait, then quit', 'Quit now', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    });
    if (response === 2) return;
    quitStarted = true;
    quitting = true;
    if (response === 0) {
      win?.hide();
      tray?.setToolTip('Creative Flow: finishing the current work, then quitting');
      await stopWorker(6 * 60 * 60_000);
    } else workerWaitMs = 0;
  }
  quitStarted = true;
  tray?.setToolTip('Creative Flow: quitting');
  await stopAll(workerWaitMs);
  if (installUpdate(relaunch || restartForUpdate)) return;
  if (relaunch) app.relaunch();
  app.exit(0);
}

// ---------------------------------------------------------------- app events

// A second start shows the running app; `--quit` asks it to quit (the updater, scripts).
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else if (process.argv.includes('--quit')) {
  app.exit(0); // nothing is running
} else {
  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--quit')) void quit();
    else if (url) showWindow();
  });
  app.on('window-all-closed', () => {
    /* keeps running in the tray */
  });
  app.on('activate', () => {
    if (url) showWindow();
  });
  // Cmd+Q, logging off, an update: same questions as the tray's Quit.
  app.on('before-quit', (e) => {
    if (quitStarted) return;
    e.preventDefault();
    void quit();
  });
  void app.whenReady().then(start);
}
