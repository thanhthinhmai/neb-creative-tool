// @ts-nocheck
export default async ({ page, shot, log }) => {
  const links = await page.locator('main a').filter({ hasText: /^(PNG|JPG)$/ }).evaluateAll(a => a.map(x => x.getAttribute('href') + ' ' + x.getAttribute('download')));
  log(links);
  await shot('st-exported');
};
