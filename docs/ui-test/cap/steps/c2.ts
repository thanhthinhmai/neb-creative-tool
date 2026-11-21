// @ts-nocheck
export default async ({ page, shot, log }) => {
  const skips = page.getByRole('button', { name: 'Skip', exact: true });
  log('skip buttons', await skips.count());
  await skips.nth(2).click(); await page.waitForTimeout(800);
  await skips.nth(1).click(); await page.waitForTimeout(800);
  log((await page.locator('main').innerText()).slice(0, 3000));
  await shot('c2-skipped');
};
