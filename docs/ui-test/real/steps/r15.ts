// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  let t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('Image model'), t.indexOf('← Back')).replace(/\n+/g, ' | '));
  await page.getByRole('button', { name: /Create video/ }).click();
  for (let i = 0; i < 30; i++) { await page.waitForTimeout(2000); if (/\/runs\//.test(page.url())) break; }
  await page.waitForTimeout(3000);
  log(page.url());
  await shot('soc-run-start');
  log((await page.locator('main').innerText()).slice(0, 2000));
};
