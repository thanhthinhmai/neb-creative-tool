// @ts-nocheck
// B: share a video for review with no Public URL and staff access off: the toast says only this computer can open it.
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/videos'); await page.waitForTimeout(2500);
  const cardEl = page.locator('main a', { hasText: 'Yelich 22' }).first().locator('xpath=ancestor::*[.//button[@aria-label="More"]][1]');
  await cardEl.locator('button[aria-label="More"]').click(); await page.waitForTimeout(500);
  await page.getByRole('menuitem', { name: /Share for review|Copy review link/ }).click();
  await page.waitForTimeout(1200);
  const toastEl = page.locator('[role="status"], [role="alert"]').filter({ hasText: /link/i });
  log('toast:', (await toastEl.allInnerTexts()).join(' || ').replace(/\s+/g, ' '));
  const clip = await page.evaluate(() => navigator.clipboard.readText().catch((e) => 'clipboard: ' + e.message));
  log('clipboard:', clip);
  await shot('share-toast-local');
};
