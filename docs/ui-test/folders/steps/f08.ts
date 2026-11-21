// @ts-nocheck
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
async function cdpDo(port, fn) {
  const b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 8000 });
  const cdp = await b.newBrowserCDPSession();
  const { targetInfos } = await cdp.send('Target.getTargets');
  const out = [];
  for (const t of targetInfos.filter((x) => x.type === 'page')) {
    const w = await cdp.send('Browser.getWindowForTarget', { targetId: t.targetId }).catch(() => null);
    if (w) out.push(await fn(cdp, w.windowId));
  }
  await b.close();
  return [...new Set(out.map((x) => JSON.stringify(x)))].join(' ');
}
const get = (cdp, id) => cdp.send('Browser.getWindowBounds', { windowId: id }).then((r) => r.bounds);
export default async ({ page, shot, log }) => {
  // pretend the last check found Grok signed in, and a job put its window off the screen
  writeFileSync(path.join(os.tmpdir(), 'ct-uitest', 'folders', 'data', 'browser', 'accounts.json'), JSON.stringify({ grok: { signedIn: true, email: null, checkedAt: Date.now() } }, null, 2));
  await cdpDo(9344, (cdp, id) => cdp.send('Browser.setWindowBounds', { windowId: id, bounds: { left: -25000, top: -25000, width: 1280, height: 900 } }));
  log('hidden: ' + (await cdpDo(9344, get)));
  await page.goto('http://127.0.0.1:3210/accounts');
  await page.waitForTimeout(25000);
  log('after the Accounts check: ' + (await cdpDo(9344, get)));
  log('grok card: ' + ((await page.locator('main').innerText()).match(/Grok[\s\S]{0,160}/)?.[0] ?? '').replace(/\n+/g, ' | '));
  await shot('grok-revealed');
};
