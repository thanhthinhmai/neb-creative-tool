// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/runs/a2a4e7f3-0033-4de6-87bf-b0ff9fd0b651'); await page.waitForTimeout(5000);
  const boxes = page.getByLabel('Keep as is (auto-fix skips this shot)');
  log('boxes', await boxes.count(), await boxes.nth(0).isChecked(), await boxes.nth(1).isChecked());
  if (!(await boxes.nth(0).isChecked())) await boxes.nth(0).click();
  await page.waitForTimeout(2500);
  log('after', await boxes.nth(0).isChecked(), await boxes.nth(1).isChecked());
  const t = await page.locator('main').innerText();
  log(t.slice(0, 1500));
  await shot('e2-keep');
};
