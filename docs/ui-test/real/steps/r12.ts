// @ts-nocheck
export default async ({ page, shot, log }) => {
  for (let i = 0; i < 3; i++) { await page.getByRole('button', { name: 'Skip', exact: true }).nth(1).click(); await page.waitForTimeout(900); }
  log((await page.locator('main').innerText()).match(/\d+ of \d+ shots kept/)?.[0]);
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(2000);
  log('---- step4', (await page.locator('main').innerText()).slice(0, 1500));
  await shot('soc-step4');
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(2500);
  await shot('soc-step5');
  log('---- step5', (await page.locator('main').innerText()).slice(0, 3500));
};
