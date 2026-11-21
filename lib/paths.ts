import os from 'node:os';
import path from 'node:path';

/**
 * Where the app keeps its data and finds its bundled tools.
 *
 * The web/VPS install sets nothing and keeps the places it always used:
 *   generated media  <project>/public/generated
 *   trash            <project>/.trash
 *   stores, profiles %LOCALAPPDATA%/creative-tool/browser (Windows)
 *   tools            <project>/node_modules, <project>/scripts
 *
 * The desktop app (Electron) sets two variables before it starts the server
 * and the worker, so everything lands in the folder the user chose and the
 * tools are found inside the installed app:
 *   APP_DATA_DIR       generated/, trash/, browser/ (profiles + account stores)
 *   APP_RESOURCES_DIR  the folder holding node_modules/ and scripts/ unpacked
 *   APP_ENV_FILE       the .env file the settings page reads (default <project>/.env.local)
 * BROWSER_PROFILES_DIR and UPSCALER_DIR still win when set.
 */

const dataDir = (): string | null => process.env.APP_DATA_DIR?.trim() || null;

/** Images, clips, voices and renders — served at /generated/<name>. */
export function generatedDir(): string {
  const data = dataDir();
  return data ? path.join(data, 'generated') : path.join(process.cwd(), 'public', 'generated');
}

/** Library files moved aside before they are deleted for good. */
export function trashDir(): string {
  const data = dataDir();
  return data ? path.join(data, 'trash') : path.join(process.cwd(), '.trash');
}

/** Chrome profiles, one folder per account; the account stores (keys, settings) sit next to them. */
export function profilesRoot(): string {
  const set = process.env.BROWSER_PROFILES_DIR?.trim();
  if (set) return set;
  const data = dataDir();
  if (data) return path.join(data, 'browser');
  return process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'creative-tool', 'browser')
    : path.join(os.homedir(), '.creative-tool', 'browser');
}

/** The folder holding node_modules/ and scripts/ (the project, or the installed app's unpacked resources). */
export function resourcesDir(): string {
  return process.env.APP_RESOURCES_DIR?.trim() || process.cwd();
}

/** The .env file whose values the settings page tells apart from ones set at run time. */
export function envFile(): string {
  return process.env.APP_ENV_FILE?.trim() || path.join(process.cwd(), '.env.local');
}

/** Real-ESRGAN (npm run upscaler:setup, or bundled with the desktop app). */
export function upscalerDir(): string {
  const set = process.env.UPSCALER_DIR?.trim();
  if (set) return set;
  const data = dataDir();
  if (data) return path.join(data, 'upscaler');
  return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), '.local', 'share'), 'creative-tool', 'upscaler');
}

/** Tools the app downloads and keeps up to date itself (yt-dlp): <data>/tools, else next to the browser profiles. */
export function toolsDir(): string {
  const data = dataDir();
  if (data) return path.join(data, 'tools');
  return path.join(path.dirname(profilesRoot()), 'tools');
}

/** Desktop installers this server hands out to staff (/desktop, /api/desktop/updates): <data>/releases, else <project>/releases. */
export function releasesDir(): string {
  const data = dataDir();
  return data ? path.join(data, 'releases') : path.join(process.cwd(), 'releases');
}

/** Running inside the desktop app (Electron sets APP_RESOURCES_DIR): it starts the worker itself and starts it again when it stops. */
export function isDesktop(): boolean {
  return Boolean(process.env.APP_RESOURCES_DIR?.trim());
}

/** How to get a worker going again, in words for this install. */
export function workerRestartHint(): string {
  return isDesktop() ? 'restart it in Settings › Worker' : 'restart it (npm run worker)';
}
