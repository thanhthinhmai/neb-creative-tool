// @ts-nocheck
import { chromium } from 'playwright-core';
async function bounds(port) {
  try {
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 8000 });
    const cdp = await b.newBrowserCDPSession();
    const { targetInfos } = await cdp.send('Target.getTargets');
    const out = [];
    for (const t of targetInfos.filter((x) => x.type === 'page')) {
      const w = await cdp.send('Browser.getWindowForTarget', { targetId: t.targetId }).catch(() => null);
      if (w) out.push(JSON.stringify((await cdp.send('Browser.getWindowBounds', { windowId: w.windowId })).bounds));
    }
    await b.close();
    return [...new Set(out)].join(' ');
  } catch (e) { return 'no chrome: ' + String(e).slice(0, 80); }
}
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/accounts');
  await page.waitForTimeout(5000);
  const card = page.locator('section, article, li, div').filter({ hasText: /^Grok/ }).filter({ has: page.getByRole('button', { name: 'Connect' }) }).last();
  await card.getByRole('button', { name: 'Connect' }).first().click();
  await page.waitForTimeout(8000);
  log('after connect: ' + (await bounds(9344)));
  await shot('grok-connect');
  // the page keeps checking the account while it waits for the sign-in
  await page.waitForTimeout(25000);
  log('after checks: ' + (await bounds(9344)));
  await page.reload();
  await page.waitForTimeout(15000);
  log('after reload checks: ' + (await bounds(9344)));
};
