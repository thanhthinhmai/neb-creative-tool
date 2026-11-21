// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('link', { name: 'Open in Editor' }).or(page.getByRole('button', { name: 'Open in Editor' })).first().click();
  await page.waitForTimeout(6000);
  log(page.url());
  await shot('editor');
  log((await page.locator('body').innerText()).slice(0, 2000));
  log('videos', await page.locator('video').evaluateAll(v => v.map(x => [x.src.slice(-60), x.readyState, x.duration, x.error?.code])));
};
