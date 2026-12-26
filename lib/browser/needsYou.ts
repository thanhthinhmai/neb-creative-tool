import { execFile } from 'node:child_process';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { logEvent } from '../accounts/events';
import { endNeedsYouRest } from '../accounts/health';
import { accountInfo, chromeIsUp, debugUrl, OFFSCREEN, placeWindows, type BrowserAccount } from './chrome';
import { knownAccount, rememberNeedsYou } from './known';

/**
 * When a service asks for the person (the owner's call, 2026-12-24): job windows stay off
 * the screen so nothing disturbs them, but a check only a person can answer (a
 * "verify you are human" page, a captcha, Flow's rights notice) brings that account's
 * window on the screen, on the tab that waits, over the other windows. Once it is
 * answered the window goes away again and the account is back in line.
 *
 * The app only shows the check: it never answers one.
 */

/** In the message of every error raised for a check on the page. */
const NEEDS_YOU = 'is waiting for you in its Chrome window:';
export const needsYouMessage = (account: BrowserAccount, what: string) => `${accountInfo(account).name} ${NEEDS_YOU} ${what}. Answer it there, then retry.`;
export const isNeedsYou = (message: string) => message.includes(NEEDS_YOU);

/** What this page waits on a person for; null when nothing. */
export async function humanCheck(page: Page): Promise<string | null> {
  // As text: a bundler's helpers do not exist inside the page.
  const found = await Promise.race([
    page.evaluate(`(() => {
      const shown = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 60 && r.height > 60 && r.bottom > 0 && r.right > 0 && s.visibility !== 'hidden' && s.opacity !== '0'; };
      const text = (document.body ? document.body.innerText : '').trim();
      if (/^(just a moment|attention required)/i.test(document.title) || /\\/cdn-cgi\\/challenge/.test(location.pathname)) return 'human';
      // A page that is only the check: a chat about it is longer.
      if (text.length < 1200 && /(verify|confirm|prove)( that)? you('re| are)( a)?( not a robot| human)|checking (if|that) (the site connection|you are human)/i.test(text)) return 'human';
      for (const f of document.querySelectorAll('iframe')) {
        if (!/recaptcha\\/(api2|enterprise)\\/bframe|hcaptcha\\.com.*challenge|arkoselabs\\.com|funcaptcha/i.test(f.src) || !shown(f)) continue;
        if (f.getBoundingClientRect().height > 200) return 'captcha';
      }
      if (location.hostname === 'flow.google.com') {
        for (const d of document.querySelectorAll('[role=dialog], mat-dialog-container')) {
          if (!shown(d)) continue;
          if (/^\\s*Rights to use this (image|video|file|media)/i.test(d.innerText)) return 'rights';
          if (d.querySelector('input[type=checkbox], mat-checkbox')) return 'welcome';
        }
      }
      return null;
    })()`) as Promise<'human' | 'captcha' | 'rights' | 'welcome' | null>,
    new Promise<null>((r) => setTimeout(() => r(null), 5000)),
  ]).catch(() => null);
  if (!found) return null;
  return { human: 'a "verify you are human" check', captcha: 'a captcha', rights: 'the "Rights to use" notice', welcome: 'a first-visit notice' }[found];
}

/** Cloudflare often passes a visitor by itself in a few seconds: only a check still there after `ms` needs the person. */
export async function lastingCheck(page: Page, ms = 15_000): Promise<string | null> {
  let what = await humanCheck(page);
  for (const until = Date.now() + ms; what && Date.now() < until; ) {
    await page.waitForTimeout(1500);
    what = await humanCheck(page);
  }
  return what;
}

/**
 * Put this account's Chrome over the other windows without taking the keyboard: Windows
 * does not let a background program take the front, but a window may be made topmost
 * and released, which leaves it above the rest. Other systems: bringToFront is enough.
 */
export async function raiseWindow(account: BrowserAccount): Promise<void> {
  if (process.platform !== 'win32') return;
  const script = `
$ErrorActionPreference='Stop'
Add-Type @'
using System;using System.Runtime.InteropServices;using System.Text;
public class CtWin{
public delegate bool P(IntPtr h,IntPtr l);
[DllImport("user32.dll")]public static extern bool EnumWindows(P p,IntPtr l);
[DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
[DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")]public static extern int GetClassName(IntPtr h,StringBuilder s,int n);
[DllImport("user32.dll")]public static extern bool SetWindowPos(IntPtr h,IntPtr a,int x,int y,int w,int hh,uint f);
public static void Raise(uint pid){EnumWindows((h,l)=>{uint p;GetWindowThreadProcessId(h,out p);var s=new StringBuilder(99);GetClassName(h,s,99);
if(p==pid&&IsWindowVisible(h)&&s.ToString()=="Chrome_WidgetWin_1"){SetWindowPos(h,new IntPtr(-1),0,0,0,0,0x13);SetWindowPos(h,new IntPtr(-2),0,0,0,0,0x13);}return true;},IntPtr.Zero);}}
'@
$c=Get-NetTCPConnection -State Listen -LocalPort ${accountInfo(account).port}|Select-Object -First 1
[CtWin]::Raise([uint32]$c.OwningProcess)`;
  await new Promise<void>((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 15_000 },
      (err) => {
        if (err) console.warn(`[chrome] ${accountInfo(account).name}: its window could not be put in front (${err.message.split('\n')[0].slice(0, 160)})`);
        resolve();
      },
    );
  });
}

/** Show this tab: its window on the screen (one the person placed there stays where it is), the tab chosen, over the other windows. */
export async function showTab(account: BrowserAccount, page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { windowId, bounds } = (await cdp.send('Browser.getWindowForTarget')) as { windowId: number; bounds: { left?: number; windowState?: string } };
    if (bounds.windowState === 'minimized') await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    if (bounds.left === OFFSCREEN.left) await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: 80, top: 40, width: 1280, height: 900 } });
  } finally {
    await cdp.detach().catch(() => {});
  }
  await page.bringToFront();
  await raiseWindow(account);
}

/** The open tab that waits for a person, and for what. */
export async function waitingTab(context: BrowserContext, except?: Page): Promise<{ page: Page; what: string } | null> {
  for (const page of context.pages()) {
    if (page === except) continue;
    const what = await humanCheck(page);
    if (what) return { page, what };
  }
  return null;
}

/**
 * A job or a check met something only the person can answer: remember it, show the tab and
 * say so (History, Telegram). Shown once: while the same request waits, a window the person
 * put aside is not pushed at them again. Never throws. Returns whether `page` must stay
 * open (false: another tab already shows the check, the caller closes its own).
 */
export async function askPerson(account: BrowserAccount, page: Page, message: string): Promise<boolean> {
  try {
    const already = Boolean((await knownAccount(account))?.blocked?.needsYou);
    await rememberNeedsYou(account, message);
    const other = already ? await waitingTab(page.context(), page) : null;
    if (!already) logEvent({ account: `browser:${account}`, kind: 'needs-login', text: message });
    if (other) return false;
    const answerable = Boolean(await humanCheck(page));
    await showTab(account, page);
    // Something this app can see on the page: it also sees when it is gone.
    if (answerable) void watchAnswer(account);
    return true;
  } catch (err) {
    console.warn(`[chrome] ${accountInfo(account).name}: could not show its window (${err instanceof Error ? err.message.slice(0, 160) : err})`);
    return true;
  }
}

const WATCH_MS = 30 * 60_000;
const watching = new Set<BrowserAccount>();

/** Until the check is answered: then the account is back in line and its window off the screen. */
async function watchAnswer(account: BrowserAccount): Promise<void> {
  if (watching.has(account)) return;
  watching.add(account);
  // unref: a script that is done must not wait for this.
  const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref());
  let clear = 0;
  try {
    for (const until = Date.now() + WATCH_MS; Date.now() < until; ) {
      await pause(5000);
      if (!(await knownAccount(account))?.blocked?.needsYou) return; // answered and cleared elsewhere
      if (!(await chromeIsUp(account).catch(() => false))) return;
      const browser = await chromium.connectOverCDP(debugUrl(account), { timeout: 10_000 }).catch(() => null);
      if (!browser) continue;
      try {
        clear = (await waitingTab(browser.contexts()[0])) ? 0 : clear + 1;
        // Twice in a row: a page between two loads shows nothing either.
        if (clear < 2) continue;
        await answered(account);
        const known = await knownAccount(account);
        if (known?.signedIn && (known.openUntil ?? 0) < Date.now()) await placeWindows(browser, 'hide').catch(() => {});
        return;
      } finally {
        await browser.close().catch(() => {});
      }
    }
  } catch (err) {
    console.warn(`[chrome] ${accountInfo(account).name}: stopped watching its window (${err instanceof Error ? err.message.slice(0, 160) : err})`);
  } finally {
    watching.delete(account);
  }
}

/** The person answered: the account takes jobs again. */
export async function answered(account: BrowserAccount): Promise<void> {
  await rememberNeedsYou(account, null);
  endNeedsYouRest(`browser:${account}`);
}
