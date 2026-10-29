/**
 * CreativeTool desktop: the Electron main process (built to desktop/dist/main.cjs).
 *   npm run desktop        the app as staff get it (`next start`; run `npm run build` first)
 *   npm run desktop:dev    the same with `next dev`
 *
 * On start, in order:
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
 * Only the start-up lives here; the app is the same code as the web/VPS install.
 * Everything that differs is environment: DATABASE_URL, APP_DATA_DIR,
 * APP_RESOURCES_DIR, APP_ENV_FILE, PG_BIN, BACKUP_DIR (lib/paths.ts).
 */
import { app, BrowserWindow, dialog, Menu, nativeImage, shell, Tray } from 'electron';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, type WriteStream } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { startEmbeddedDb, type EmbeddedDb } from '../lib/db/embedded';

const DEV = process.argv.includes('--dev');
const FIRST_PORT = 3210;

// Before anything reads it: the folder name of the app's own settings (window, cookies).
app.setName('CreativeTool');
app.setPath('userData', path.join(app.getPath('appData'), 'CreativeTool'));

/** The app's code and tools: the project folder here, resources/app once packaged. */
const resources = app.isPackaged ? path.join(process.resourcesPath, 'app') : path.resolve(__dirname, '..', '..');
const dist = path.join(resources, 'desktop', 'dist');
/** Tools fetched for this OS by `npm run desktop:vendor` (pg_dump, Real-ESRGAN). */
const vendor = app.isPackaged ? path.join(process.resourcesPath, 'vendor') : path.join(resources, 'desktop', 'vendor', `${process.platform}-${process.arch}`);

// ---------------------------------------------------------------- data folder

interface DesktopConfig {
  dataDir?: string;
  trayHintShown?: boolean;
}
const configFile = () => path.join(app.getPath('userData'), 'desktop.json');

function readConfig(): DesktopConfig {
  try {
    return JSON.parse(readFileSync(configFile(), 'utf8')) as DesktopConfig;
  } catch {
    return {};
  }
}

/** Videos, database, logins: CT_DATA_DIR, else the saved choice, else a folder next to the app's settings. */
function dataDir(): string {
  const dir = process.env.CT_DATA_DIR?.trim() || readConfig().dataDir || path.join(app.getPath('userData'), 'data');
  mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------------------------------------------------------------- logs

const logs = new Map<string, WriteStream>();

/** <data>/logs/<name>.log, renamed to .1 at start when over 10 MB. */
function logTo(name: string): WriteStream {
  let s = logs.get(name);
  if (s) return s;
  const dir = path.join(DATA, 'logs');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.log`);
  try {
    if (statSync(file).size > 10 * 1024 * 1024) renameSync(file, `${file}.1`);
  } catch {
    /* no log yet */
  }
  s = createWriteStream(file, { flags: 'a' });
  logs.set(name, s);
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
    ...process.env,
    ...(app.isPackaged ? {} : readEnvFile(path.join(resources, '.env.local'))),
    ...readEnvFile(envFile),
    ELECTRON_RUN_AS_NODE: '1',
    DATABASE_URL: db!.url,
    APP_DATA_DIR: DATA,
    APP_RESOURCES_DIR: resources,
    APP_ENV_FILE: envFile,
    BACKUP_DIR: path.join(DATA, 'backup'),
    ...(bin ? { PG_BIN: bin } : {}),
    ...upscaler(),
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
let db: EmbeddedDb | null = null;
let url = '';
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
      srv.once('listening', () => srv.close(() => resolve(p)));
      srv.listen(p, '127.0.0.1');
    };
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
  db = await startEmbeddedDb({ dir: path.join(DATA, 'db'), log: (l) => log('db', l) });
  log('desktop', `database on 127.0.0.1:${db.port}`);
}

async function migrate() {
  step('Updating the database');
  const c = run('migrate', [path.join(dist, 'migrate.cjs')]);
  const code = await c.exited;
  if (code !== 0) throw new Error(`The database update failed (logs/migrate.log). Nothing was changed after the backup.`);
}

function startNext(port: number) {
  const nextBin = path.join(resources, 'node_modules', 'next', 'dist', 'bin', 'next');
  run('next', [nextBin, DEV ? 'dev' : 'start', '-H', '127.0.0.1', '-p', String(port)]);
}

/** The worker, started again when it stops on its own (at most 3 times a minute). */
function startWorker() {
  const c = run('worker', [path.join(dist, 'worker.cjs')], { ipc: true });
  void c.exited.then((code) => {
    if (quitting) return;
    const now = Date.now();
    restarts = [...restarts.filter((t) => now - t < 60_000), now];
    if (restarts.length > 3) {
      dialog.showErrorBox('CreativeTool', `The worker keeps stopping (exit ${code}). Videos are not being made.\nSee logs/worker.log, then quit and open the app again.`);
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

function showWindow() {
  if (!win) {
    win = new BrowserWindow({ width: 1440, height: 900, minWidth: 1024, minHeight: 640, show: false, icon: icon(), title: 'CreativeTool', autoHideMenuBar: true });
    win.once('ready-to-show', () => {
      win?.show();
      splash?.close();
      splash = null;
    });
    // Links to other sites open in the browser; the app's own stay in the window.
    win.webContents.setWindowOpenHandler(({ url: to }) => {
      if (to.startsWith(url)) return { action: 'allow' };
      void shell.openExternal(to);
      return { action: 'deny' };
    });
    win.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      win?.hide();
      if (process.platform === 'win32' && !readConfig().trayHintShown) {
        tray?.displayBalloon({ title: 'CreativeTool is still running', content: 'Videos keep being made. Quit from this icon.' });
        writeFileSync(configFile(), JSON.stringify({ ...readConfig(), trayHintShown: true }));
      }
    });
    void win.loadURL(url);
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function buildTray() {
  tray = new Tray(icon().resize({ width: 16, height: 16 }));
  tray.setToolTip('CreativeTool');
  tray.on('click', showWindow);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open CreativeTool', click: showWindow },
      { label: 'Open in browser', click: () => void shell.openExternal(url) },
      { type: 'separator' },
      { label: 'Data folder', click: () => void shell.openPath(DATA) },
      { label: 'Logs', click: () => void shell.openPath(path.join(DATA, 'logs')) },
      { type: 'separator' },
      { label: 'Quit', click: () => void quit() },
    ]),
  );
}

async function start() {
  DATA = dataDir();
  log('desktop', `start ${app.getVersion()}${DEV ? ' (dev)' : ''}, data ${DATA}, code ${resources}`);
  showSplash();
  try {
    if (!DEV && !existsSync(path.join(resources, '.next', 'BUILD_ID'))) throw new Error('The app is not built: run `npm run build` first (or `npm run desktop:dev`).');
    stopLeftovers();
    log('desktop', `tools: pg_dump ${pgBin() ?? 'missing (no backups)'}; Real-ESRGAN ${upscaler().UPSCALER_DIR ?? 'not shipped'}`);
    await startDb();
    await migrate();
    step('Starting the app');
    const port = await freePort(FIRST_PORT);
    url = `http://127.0.0.1:${port}`;
    startNext(port);
    startWorker();
    await waitForApp(DEV ? 180_000 : 90_000);
    buildTray();
    showWindow();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    log('desktop', `start failed: ${msg}`);
    dialog.showErrorBox('CreativeTool could not start', `${msg}\n\nData: ${DATA}`);
    await stopAll();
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
    writeFileSync(pidsFile(), '{}');
  } catch {
    /* no data folder */
  }
}

let quitStarted = false;
async function quit() {
  if (quitStarted) return;
  let workerWaitMs = 15_000;
  const busy = await busyWork();
  if (busy.length) {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'CreativeTool',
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
      tray?.setToolTip('CreativeTool: finishing the current work, then quitting');
      await stopWorker(6 * 60 * 60_000);
    } else workerWaitMs = 0;
  }
  quitStarted = true;
  tray?.setToolTip('CreativeTool: quitting');
  await stopAll(workerWaitMs);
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
