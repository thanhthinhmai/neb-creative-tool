// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /uitest/ }).filter({ hasNotText: 'Account menu' }).last().click().catch(e => log('own menu', e.message));
  await page.waitForTimeout(300);
  log('own row menu:', await page.locator('[role=menu]').innerText().catch(() => 'none'));
  await page.keyboard.press('Escape');
  await page.goto('http://127.0.0.1:3211/settings?tab=tokens');
  await page.waitForTimeout(2000);
  await page.getByRole('button', { name: 'New token' }).click();
  await page.waitForTimeout(600);
  await shot('token-new');
  const d = page.locator('[role=dialog]');
  log(await d.innerText().catch(async () => (await page.locator('main').innerText()).slice(0, 1500)));
};
