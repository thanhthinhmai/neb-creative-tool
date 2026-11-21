// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/settings');
  await page.waitForTimeout(3000);
  const tab = page.getByText(/QC & auto-fix/i).first();
  await tab.click();
  await page.waitForTimeout(2500);
  const f = page.getByText('Flow credits per run', { exact: true });
  await f.scrollIntoViewIfNeeded();
  const field = f.locator('xpath=ancestor::*[.//input][1]');
  log('field text:', await field.innerText());
  log('value:', await field.locator('input').inputValue());
  log('url', page.url());
  await shot('a1-limits');
};
