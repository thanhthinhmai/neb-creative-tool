// @ts-nocheck
export default async ({ page, shot, log }) => {
  const b = page.getByRole('button', { name: 'More for uitest fake 2' });
  await b.scrollIntoViewIfNeeded();
  await b.click();
  await page.waitForTimeout(400);
  await shot('key2-menu');
  log(await page.locator('[role=menu]').innerText());
  await page.getByRole('menuitem', { name: 'Move to top' }).click();
  await page.waitForTimeout(1500);
  await shot('key2-moved');
  const t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('Grok video (xAI)'), t.indexOf('Grok video (xAI)') + 300));
};
