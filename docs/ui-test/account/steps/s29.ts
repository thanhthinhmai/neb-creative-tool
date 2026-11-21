// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: 'More for uitest fake proxy' }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await page.waitForTimeout(500);
  await shot('proxy-remove-confirm');
  const d = page.locator('[role=dialog], [role=alertdialog]').last();
  log(await d.innerText());
  await d.getByRole('button', { name: 'Remove' }).click();
  await page.waitForTimeout(1500);
  await shot('proxy-removed');
  log(await page.locator('main').innerText().then(t => t.slice(t.indexOf('Your proxies'), t.indexOf('Your proxies') + 400)));
  await page.goto('http://127.0.0.1:3211/accounts?tab=keys');
  await page.waitForTimeout(2500);
  log('etsy proxy now:', await page.locator('main select').last().evaluate(s => s.options[s.selectedIndex].text));
  log((await page.locator('main').innerText()).includes('Proxy not working'));
};
