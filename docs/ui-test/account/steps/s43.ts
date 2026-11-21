// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await log(await page.locator('main button').evaluateAll(b => b.map(x => x.getAttribute('aria-label') + '/' + x.textContent.trim()).filter(s => /⋯|More|Actions/i.test(s))));
  await page.locator('main button').filter({ hasText: '⋯' }).first().click();
  log(await page.locator('[role=menu]').innerText());
  await page.getByRole('menuitem', { name: /Revoke|Delete|Remove/ }).first().click();
  await page.waitForTimeout(500);
  const d = page.locator('[role=dialog], [role=alertdialog]').last();
  log(await d.innerText());
  await d.getByRole('button').last().click();
  await page.waitForTimeout(1500);
  await shot('token-revoked');
  const t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('New token'), t.indexOf('For agents')));
};
