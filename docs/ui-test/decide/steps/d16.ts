// @ts-nocheck
// E: the Edit video toolbar's "Last: …" at the normal window width and a narrow one.
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/edit-video/cd87084e-1ff0-4716-8f59-81227112b56f'); await page.waitForTimeout(3000);
  const last = page.locator('main span', { hasText: /^Last:/ }).first();
  const info = async () => last.evaluate((e) => ({ w: Math.round(e.getBoundingClientRect().width), text: e.textContent, title: e.title, cut: e.scrollWidth > e.clientWidth }));
  log('normal', JSON.stringify(await info()));
  await last.scrollIntoViewIfNeeded();
  await shot('ev-toolbar-normal');
  const s = await page.context().newCDPSession(page);
  const { windowId, bounds } = await s.send('Browser.getWindowForTarget');
  for (const width of [1100, 900]) {
    await s.send('Browser.setWindowBounds', { windowId, bounds: { width, height: bounds.height } });
    await page.waitForTimeout(1200);
    log(width, JSON.stringify(await info()));
    await last.scrollIntoViewIfNeeded();
    await shot(`ev-toolbar-${width}`);
  }
  await s.send('Browser.setWindowBounds', { windowId, bounds: { width: bounds.width, height: bounds.height } });
};
