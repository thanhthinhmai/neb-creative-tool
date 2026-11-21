// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=users');
  await page.waitForTimeout(2000);
  await page.getByRole('button', { name: 'Add user' }).click();
  await page.waitForTimeout(600);
  await shot('add-user');
  const d = page.locator('[role=dialog]');
  log(await d.innerText().catch(() => 'no dialog'));
  log((await page.locator('main').innerText()).slice(-700));
  log(await page.locator('main input:visible, [role=dialog] input, [role=dialog] select').evaluateAll(els => els.map(e => `${e.tagName} ${e.type} ${e.getAttribute('aria-label')} ${e.placeholder}`)));
};
