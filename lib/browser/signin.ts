import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fetchFor, ProxyDown, proxyOf, proxyUrlFor } from '../proxy/proxy';
import { blockWebRtcLeak, CHROME, profileDir } from './chrome';

/**
 * Sign-ins that happen in a web page — ChatGPT · direct (Codex) and Claude ·
 * plan — opened through the account's proxy, so the provider sees the same IP
 * at sign-in as for every later request of that account.
 *
 * With a proxy: a Chrome window of its own (a profile per account, so the
 * cookies of two accounts never mix), going out through the proxy's local
 * forwarder, WebRTC unable to show the real IP. Chrome does not proxy
 * localhost, so the sign-in's callback to this computer (Codex
 * localhost:1455, Claude Code's own port) still arrives. Without a proxy:
 * nothing is opened here, the page opens the link in the person's own
 * browser as before. The proxy down: ProxyDown is thrown — the sign-in is not
 * done from this computer's own IP instead.
 */

const root = () => path.dirname(profileDir('flow'));

/** The Chrome profile an account signs in with. */
export const signinProfile = (accountId: string) => path.join(root(), `signin-${accountId.replace(/[^a-z0-9]+/gi, '-')}`);

/** The proxy name an account's sign-in would go through; null without one. */
export function signinProxyName(accountId: string): string | null {
  return proxyOf(accountId)?.name ?? null;
}

export async function openSigninWindow(accountId: string, url: string): Promise<{ opened: boolean; proxyName: string | null }> {
  const p = proxyOf(accountId);
  if (!p) return { opened: false, proxyName: null };
  const local = await proxyUrlFor(accountId); // ProxyDown when its forwarder cannot start
  if (!local) return { opened: false, proxyName: null };
  // The proxy itself must answer, or the window would open onto nothing: say so instead.
  try {
    const f = await fetchFor(accountId);
    const res = await f('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`ipify answered ${res.status}`);
  } catch (err) {
    if (err instanceof ProxyDown) throw err;
    throw new ProxyDown(p.name, err instanceof Error ? err.message.slice(0, 100) : String(err));
  }
  const dir = signinProfile(accountId);
  mkdirSync(dir, { recursive: true });
  // A window still open from before goes out through the proxy it was opened with: Chrome would
  // only add a tab to it. When the account's proxy changed since, close it first.
  const marker = path.join(dir, 'opened-proxy.txt');
  let had: string | null = null;
  try {
    had = readFileSync(marker, 'utf8').trim();
  } catch {
    /* never opened */
  }
  if (had !== null && had !== local) closeSigninWindow(accountId);
  blockWebRtcLeak(dir);
  writeFileSync(marker, local);
  const child = spawn(CHROME, [`--user-data-dir=${dir}`, `--proxy-server=${local}`, '--no-first-run', '--no-default-browser-check', '--new-window', url], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  return { opened: true, proxyName: p.name };
}

/**
 * Close an account's sign-in window (it has no debugging port): end the Chrome
 * processes started with that profile. Waits until they are gone. Never throws.
 */
export function closeSigninWindow(accountId: string): number {
  const dir = signinProfile(accountId);
  const pids = signinPids(dir);
  for (const pid of pids) {
    try {
      process.kill(pid);
    } catch {
      /* already gone */
    }
  }
  for (let i = 0; i < 25 && signinPids(dir).length; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  return pids.length;
}

/** The Chrome processes whose --user-data-dir is this profile. */
function signinPids(dir: string): number[] {
  const want = path.resolve(dir).toLowerCase();
  const matches = (cmd: string) => {
    const m = /--user-data-dir=(?:"([^"]+)"|(\S+))/.exec(cmd);
    const got = m ? path.resolve(m[1] ?? m[2]).toLowerCase() : null;
    return got === want;
  };
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\'" | ForEach-Object { "$($_.ProcessId)\t$($_.CommandLine)" }',
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 15_000 },
      );
      return out
        .split(/\r?\n/)
        .map((l) => l.split('\t'))
        .filter(([pid, cmd]) => pid && cmd && matches(cmd))
        .map(([pid]) => Number(pid));
    }
    const out = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', timeout: 15_000 });
    return out
      .split('\n')
      .map((l) => /^\s*(\d+)\s+(.*)$/.exec(l))
      .filter((m): m is RegExpExecArray => Boolean(m && /chrome/i.test(m[2]) && matches(m[2])))
      .map((m) => Number(m[1]));
  } catch {
    return [];
  }
}

/**
 * A stand-in for the browser a CLI opens its sign-in with (BROWSER=…): it only
 * writes the link to a file, so nothing opens from this computer's own IP and
 * the app opens the link through the proxy instead. Returns the program and
 * the file the link lands in.
 */
export function captureBrowser(accountId: string): { program: string; file: string } {
  const dir = path.join(root(), 'signin-links');
  mkdirSync(dir, { recursive: true });
  const name = accountId.replace(/[^a-z0-9]+/gi, '-');
  const file = path.join(dir, `${name}.txt`);
  if (process.platform === 'win32') {
    const program = path.join(dir, `${name}.cmd`);
    writeFileSync(program, `@echo %* > "${file}"\r\n`);
    return { program, file };
  }
  const program = path.join(dir, `${name}.sh`);
  writeFileSync(program, `#!/bin/sh\nprintf '%s' "$1" > '${file}'\n`, { mode: 0o755 });
  return { program, file };
}
