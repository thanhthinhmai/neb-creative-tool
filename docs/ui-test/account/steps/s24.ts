// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=proxies');
  await page.waitForTimeout(2000);
  await page.getByRole('button', { name: 'Add proxy' }).first().click();
  await page.waitForTimeout(600);
  await shot('proxy-add');
  const d = page.locator('[role=dialog]');
  log(await d.innerText());
  log(await d.locator('input, textarea, select').evaluateAll(els => els.map(e => `${e.tagName} ${e.type} ${e.getAttribute('aria-label')} ${e.placeholder}`)));
};
