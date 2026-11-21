// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/create?project=129b2a40-be77-4594-980b-012c417a931a'); await page.waitForTimeout(4000);
  for (let i = 0; i < 2; i++) { await page.getByRole('button', { name: /^Next/ }).last().click(); await page.waitForTimeout(2500); }
  log((await page.locator('main').innerText()).slice(0, 2500));
  await shot('c9-look');
};
