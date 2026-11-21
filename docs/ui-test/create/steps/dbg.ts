// @ts-nocheck
export default async ({ page, shot, log }) => {
  log(await page.evaluate(() => [document.visibilityState, document.hasFocus(), window.screenX, window.screenY, outerWidth, outerHeight]));
  const s = await page.context().newCDPSession(page);
  const t0 = Date.now();
  const r = await Promise.race([s.send('Page.captureScreenshot', { format: 'png' }).then(() => 'ok'), new Promise(r => setTimeout(() => r('timeout'), 10000))]);
  log('cdp shot', r, Date.now() - t0);
};
