/**
 * New versions of the desktop app.
 *
 *   GitHub Releases ──(Host, with the owner's token)──▶ <data>/releases ──▶ staff computers
 *
 * - GitHub Actions builds the installers and puts them on a release of the
 *   (private) repo (.github/workflows/desktop.yml).
 * - The Host copies the newest release into its releases folder, with the
 *   GitHub token the owner entered at setup. Without a token, the owner copies
 *   a release's files into the folder by hand (tray › Updates › Releases folder).
 * - The server hands the folder out: /desktop to download, /api/desktop/updates
 *   for the apps. Staff computers check there with their session cookie.
 * - Windows updates itself (electron-updater, NSIS): it downloads in the
 *   background and installs when the app quits, or at once with "Restart to update".
 * - A Mac is told and downloads the DMG; an unsigned app cannot replace itself.
 * The Host updates the same way, from its own folder (a small loopback server).
 */
import { app, dialog, session, shell, type BrowserWindow } from 'electron';
import { autoUpdater } from 'electron-updater';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { compareVersions, listReleases, SERVABLE, type DesktopRelease } from '../lib/desktop/releases';

export type UpdateSource = { kind: 'host'; dir: string } | { kind: 'client'; server: string };

interface Options {
  source: UpdateSource;
  log: (line: string) => void;
  window: () => BrowserWindow | null;
  /** The tray shows "Restart to update" once a version is ready. */
  changed: () => void;
}

const SESSION_COOKIE = 'ct_session';
const winAuto = () => process.platform === 'win32' && app.isPackaged;

let opts: Options | null = null;
let ready: string | null = null;
let checking = false;
let told = '';
let feed = '';

/** The version downloaded and waiting to install (Windows), or null. */
export const updateReady = () => ready;

export function initUpdates(o: Options) {
  opts = o;
  if (!winAuto()) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false; // the app quits through quit(), which installs it
  autoUpdater.disableDifferentialDownload = true; // whole file: plain GETs through the app's server
  autoUpdater.disableWebInstaller = true;
  // Failures are logged once, short, by checkForUpdates.
  autoUpdater.logger = { info: (m) => o.log(`updater: ${m}`), warn: (m) => o.log(`updater: ${m}`), error: () => {}, debug: () => {} };
  autoUpdater.on('update-downloaded', (info) => {
    ready = info.version;
    o.log(`update: ${info.version} downloaded, installs when the app quits`);
    o.changed();
    void dialog
      .showMessageBox({
        type: 'info',
        title: 'Creative Flow',
        message: `Creative Flow ${info.version} is ready.`,
        detail: 'Restart now to install it, or it installs the next time the app quits. Installing takes a few minutes; the app opens again by itself.',
        buttons: ['Restart now', 'Later'],
        cancelId: 1,
      })
      .then(({ response }) => {
        if (response === 0) restartHook?.();
      });
  });
}

let restartHook: (() => void) | null = null;
/** main.ts: how to quit for "Restart now" (it asks first when a paid job is running). */
export function onRestartForUpdate(fn: () => void) {
  restartHook = fn;
}

/** After everything is stopped: run the installer instead of just exiting. Returns false when there is none. */
export function installUpdate(runAfter: boolean): boolean {
  if (!ready || !winAuto()) return false;
  opts?.log(`update: installing ${ready}`);
  // Not silent: the installer shows its progress window. It takes a few
  // minutes, and without it the app looks gone (the old files are removed first).
  autoUpdater.quitAndInstall(false, runAfter);
  return true;
}

async function sessionHeaders(server: string): Promise<Record<string, string> | null> {
  const [c] = await session.defaultSession.cookies.get({ url: server, name: SESSION_COOKIE });
  return c ? { cookie: `${SESSION_COOKIE}=${c.value}` } : null;
}

const info = (message: string, detail?: string) => void dialog.showMessageBox({ type: 'info', title: 'Creative Flow', message, detail });

/** Looks for a newer version. `manual`: the tray's "Check for updates", which always answers. */
export async function checkForUpdates(manual = false) {
  if (!opts || checking) return;
  if (!app.isPackaged) {
    if (manual) info('Updates work in the installed app only.');
    return;
  }
  checking = true;
  try {
    if (winAuto()) await checkWindows(manual);
    else await checkOther(manual);
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).split('\n')[0];
    // No latest.yml there: the folder has no Windows release yet, which is not an error.
    if (/latest\.yml.*404|404.*latest\.yml/i.test(msg)) {
      if (manual) info(`You have the newest version (${app.getVersion()}).`, opts.source.kind === 'host' ? hostHint() : 'The team server has no newer version.');
      return;
    }
    opts.log(`update check failed: ${msg}`);
    if (manual) info('Could not check for updates.', msg);
  } finally {
    checking = false;
  }
}

async function checkWindows(manual: boolean) {
  const o = opts!;
  if (ready) {
    if (manual) restartHook?.();
    return;
  }
  let headers: Record<string, string> = {};
  if (o.source.kind === 'host') {
    feed ||= await serveFolder(o.source.dir);
  } else {
    const h = await sessionHeaders(o.source.server);
    if (!h) {
      if (manual) info('Sign in first, then check again.');
      return;
    }
    headers = h;
    feed = `${o.source.server}/api/desktop/updates/`;
  }
  autoUpdater.setFeedURL({ provider: 'generic', url: feed });
  autoUpdater.requestHeaders = headers;
  const r = await autoUpdater.checkForUpdates();
  if (!r?.isUpdateAvailable) {
    if (manual) info(`You have the newest version (${app.getVersion()}).`, o.source.kind === 'host' ? hostHint() : undefined);
    return;
  }
  o.log(`update: ${r.updateInfo.version} found, downloading`);
  if (manual) info(`Downloading Creative Flow ${r.updateInfo.version}.`, 'You are told when it is ready to install.');
}

/** macOS (and Linux): no self-update without signing — say so and hand over the installer. */
async function checkOther(manual: boolean) {
  const o = opts!;
  const os = process.platform === 'darwin' ? 'mac' : process.platform;
  let list: DesktopRelease[];
  if (o.source.kind === 'host') list = listReleases(o.source.dir);
  else {
    const h = await sessionHeaders(o.source.server);
    if (!h) {
      if (manual) info('Sign in first, then check again.');
      return;
    }
    const r = await fetch(`${o.source.server}/api/desktop/updates`, { headers: h, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`The server answered ${r.status}.`);
    list = ((await r.json()) as { releases: DesktopRelease[] }).releases;
  }
  const r = list.find((x) => x.os === os && (x.arch === process.arch || x.arch === 'universal'));
  if (!r || compareVersions(r.version, app.getVersion()) <= 0) {
    if (manual) info(`You have the newest version (${app.getVersion()}).`, o.source.kind === 'host' ? hostHint() : undefined);
    return;
  }
  if (!manual && told === r.version) return;
  told = r.version;
  o.log(`update: ${r.version} available (${r.name})`);
  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: 'Creative Flow',
    message: `Creative Flow ${r.version} is available.`,
    detail: `You have ${app.getVersion()}. Open the installer, quit Creative Flow, and drag the new one over the old one in Applications. Your data stays.`,
    buttons: [o.source.kind === 'host' ? 'Open the installer' : 'Download', 'Later'],
    cancelId: 1,
  });
  if (response !== 0) return;
  if (o.source.kind === 'host') void shell.openPath(path.join(o.source.dir, r.name));
  else download(`${o.source.server}/api/desktop/updates/${r.name}`);
}

/** Downloads with the window's session (it carries the sign-in) to Downloads, then opens it. */
function download(fileUrl: string) {
  const w = opts?.window();
  if (!w) return void shell.openExternal(fileUrl);
  w.webContents.session.once('will-download', (_e, item) => {
    const to = path.join(app.getPath('downloads'), item.getFilename());
    item.setSavePath(to);
    item.once('done', (_d, state) => {
      if (state === 'completed') void shell.openPath(to);
      else info('The download did not finish.', state);
    });
  });
  w.webContents.downloadURL(fileUrl);
}

const hostHint = () =>
  'New versions come from GitHub Releases when an update token is set (Change setup…), or copy the files of a release into the releases folder (tray › Updates › Releases folder).';

// ---------------------------------------------------------------- the Host's folder

/** The releases folder on a loopback port, for the Host's own updater (no sign-in needed there). */
function serveFolder(dir: string): Promise<string> {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').split('?')[0].slice(1));
    const file = path.join(dir, name);
    if (!SERVABLE.test(name) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-length': statSync(file).size, 'cache-control': 'no-store' });
    if (req.method === 'HEAD') res.end();
    else createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const a = server.address();
      resolve(`http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}/`);
    });
  });
}

interface Asset {
  name: string;
  size: number;
}

/** Where a release comes from: its files, and how to fetch one. */
interface ReleaseSource {
  what: string;
  latest: () => Promise<{ tag: string; assets: Asset[] }>;
  fetchFile: (name: string) => Promise<Response>;
}

/** The newest release of the repo, read with the owner's GitHub token. */
function gitHubSource(repo: string, token: string): ReleaseSource {
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'CreativeTool', 'x-github-api-version': '2022-11-28' };
  const urls = new Map<string, string>();
  return {
    what: 'GitHub',
    latest: async () => {
      const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers, signal: AbortSignal.timeout(20_000) });
      if (r.status === 401) throw new Error('GitHub refused the update token (wrong or expired).');
      if (r.status === 404) throw new Error(`No release on ${repo} yet, or the token cannot read that repository.`);
      if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
      const rel = (await r.json()) as { tag_name: string; assets: (Asset & { url: string })[] };
      for (const a of rel.assets) urls.set(a.name, a.url);
      return { tag: rel.tag_name, assets: rel.assets };
    },
    fetchFile: (name) => fetch(urls.get(name)!, { headers: { ...headers, accept: 'application/octet-stream' }, signal: AbortSignal.timeout(30 * 60_000) }),
  };
}

/** The newest release through the license server (lib/license/releases.ts), with this computer's lease. */
function licenseSource(server: string, lease: string): ReleaseSource {
  const headers = { 'x-ct-lease': lease, 'user-agent': 'CreativeTool' };
  return {
    what: 'the license server',
    latest: async () => {
      const r = await fetch(`${server}/api/license/releases`, { headers, signal: AbortSignal.timeout(20_000) });
      const j = (await r.json().catch(() => null)) as { tag?: string; assets?: Asset[]; error?: string } | null;
      if (!r.ok || !j?.tag || !j.assets) throw new Error(j?.error ?? `The license server answered ${r.status}.`);
      return { tag: j.tag, assets: j.assets };
    },
    fetchFile: (name) => fetch(`${server}/api/license/releases/${encodeURIComponent(name)}`, { headers, signal: AbortSignal.timeout(30 * 60_000) }),
  };
}

export const mirrorGitHub = (repo: string, token: string, dir: string, log: (l: string) => void) => mirror(gitHubSource(repo, token), dir, log);
export const mirrorLicensed = (server: string, lease: string, dir: string, log: (l: string) => void) => mirror(licenseSource(server, lease), dir, log);

/**
 * Copies the newest release's installers into the folder. Installers
 * first, the yml files last (an updater never sees a version whose file is not
 * there yet); then older installers are removed. Returns the release's tag.
 */
async function mirror(source: ReleaseSource, dir: string, log: (l: string) => void): Promise<string> {
  const rel = await source.latest();
  const assets = rel.assets.filter((a) => SERVABLE.test(a.name) && !a.name.endsWith('.blockmap'));
  assets.sort((a, b) => Number(a.name.endsWith('.yml')) - Number(b.name.endsWith('.yml')));
  mkdirSync(dir, { recursive: true });
  for (const a of assets) {
    const to = path.join(dir, a.name);
    // Installers carry the version in their name, so the same size means the same file.
    // The yml files keep their names and often their size too: always fetched again.
    if (!a.name.endsWith('.yml') && existsSync(to) && statSync(to).size === a.size) continue;
    log(`update: downloading ${a.name} from ${rel.tag}`);
    const part = `${to}.part`;
    const res = await source.fetchFile(a.name);
    if (!res.ok || !res.body) throw new Error(`Downloading ${a.name}: ${source.what} answered ${res.status}.`);
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), createWriteStream(part));
    if (statSync(part).size !== a.size) throw new Error(`Downloading ${a.name}: the file came out short.`);
    renameSync(part, to);
  }
  const keep = new Set(assets.map((a) => a.name));
  for (const f of readdirSync(dir)) {
    if (keep.has(f) || !/^CreativeTool-.+\.(exe|dmg|zip|blockmap|part)$/.test(f)) continue;
    rmSync(path.join(dir, f), { force: true });
  }
  return rel.tag;
}
