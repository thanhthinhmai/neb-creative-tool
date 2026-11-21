// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/videos');
  await page.waitForTimeout(3000);
  await page.locator('article').first().getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Video page' }).click();
  await page.waitForTimeout(5000);
  const show = page.getByRole('button', { name: /Show steps/ });
  if (await show.count()) await show.click();
  await page.waitForTimeout(800);
  log((await page.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 900));
  await shot('run-page');
};
