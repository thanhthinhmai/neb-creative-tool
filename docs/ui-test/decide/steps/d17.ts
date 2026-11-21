// @ts-nocheck
export default async ({ page, shot, log }) => {
  const last = page.locator('main span', { hasText: /^Last:/ }).first();
  const info = async () => last.evaluate((e) => ({ w: Math.round(e.getBoundingClientRect().width), cut: e.scrollWidth > e.clientWidth }));
  for (const width of [1100, 820]) {
    await page.setViewportSize({ width, height: 860 });
    await page.waitForTimeout(1000);
    log(width, JSON.stringify(await info()));
    await last.scrollIntoViewIfNeeded();
    await shot(`ev-toolbar-${width}`);
  }
  await page.setViewportSize(null).catch(async () => {});
};
