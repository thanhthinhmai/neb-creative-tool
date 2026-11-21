// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/editor/a2a4e7f3-0033-4de6-87bf-b0ff9fd0b651'); await page.waitForTimeout(5000);
  await shot('e1-editor');
  await page.getByRole('button', { name: /Export MP4/ }).click();
  await page.waitForTimeout(3000);
  const dlg = page.locator('[role="dialog"]');
  if (await dlg.count()) log('dialog:', (await dlg.first().innerText()).slice(0, 800));
  await shot('e1-export-clicked');
  const until = Date.now() + 240000;
  while (Date.now() < until) {
    const t = await page.locator('body').innerText();
    if (/Download|Exported|export (is )?ready|failed/i.test(t)) break;
    await page.waitForTimeout(5000);
  }
  log((await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 1500));
  await shot('e1-export-done');
};
