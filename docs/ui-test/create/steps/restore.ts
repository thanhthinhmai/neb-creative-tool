// @ts-nocheck
// The window gets minimized (screenX -32000) and then does not paint: screenshots hang. Restore it.
export default async ({ page, log }) => {
  const s = await page.context().newCDPSession(page);
  try {
    const { windowId } = await s.send('Browser.getWindowForTarget');
    await s.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    log('restored via CDP');
  } catch (e) { log('cdp restore failed', e.message); }
  await page.waitForTimeout(1000);
  log(await page.evaluate(() => [window.screenX, window.screenY, outerWidth, outerHeight]));
};
