// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=proxies'); await page.waitForTimeout(2000);
  await page.getByRole('button', { name: 'Add proxy' }).first().click();
  const m = page.locator('main');
  await m.locator('input').nth(0).fill('http://uitest:fakepass@203.0.113.10:8080');
  await m.locator('input').nth(1).fill('uitest fake proxy');
  await page.getByRole('button', { name: 'Add and test' }).click();
  await page.getByText('Testing…').waitFor({ state: 'detached', timeout: 90000 });
  await page.waitForTimeout(800);
  await shot('proxy-timeout-wording');
  const t = await m.innerText();
  log(t.slice(t.indexOf('uitest fake proxy'), t.indexOf('uitest fake proxy') + 200));
  await page.getByRole('button', { name: 'More for uitest fake proxy' }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await page.locator('[role=dialog], [role=alertdialog]').last().getByRole('button', { name: 'Remove' }).click();
  await page.waitForTimeout(1000);
  await page.goto('http://127.0.0.1:3211/settings?tab=activity'); await page.waitForTimeout(3000);
  await shot('activity-key-names');
  log((await m.innerText()).split('By hand')[1]);
  await page.goto('http://127.0.0.1:3211/settings?tab=webhooks'); await page.waitForTimeout(2500);
  log('public url:', await m.locator('input').first().inputValue(), await m.locator('input').first().getAttribute('placeholder'));
};
