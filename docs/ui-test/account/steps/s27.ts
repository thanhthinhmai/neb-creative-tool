// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /More for uitest fake proxy|⋯/ }).last().click();
  await page.waitForTimeout(400);
  log(await page.locator('[role=menu]').innerText());
  await page.getByRole('menuitem', { name: /Edit|Rename/ }).first().click();
  await page.waitForTimeout(600);
  await shot('proxy-edit');
  log(await page.locator('main').innerText().then(t => t.slice(t.indexOf('Your proxies'), t.indexOf('Your proxies') + 800)));
  log(await page.locator('main input:visible').evaluateAll(els => els.map(e => `${e.placeholder}=${e.value}`)));
};
