// @ts-nocheck
// B: set a Public URL (Settings › Webhooks), then the review link is built on it, with no note.
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/settings?tab=webhooks'); await page.waitForTimeout(2500);
  const input = page.getByLabel('Public URL');
  log('public url before:', await input.inputValue());
  await input.fill('https://ads.example.com');
  await input.locator('xpath=following::button[1]').click(); await page.waitForTimeout(1500);
  log('after save:', await input.inputValue());
  await shot('public-url-saved');
  await page.goto('http://127.0.0.1:3210/videos'); await page.waitForTimeout(2500);
  const cardEl = page.locator('main a', { hasText: 'Yelich 22' }).first().locator('xpath=ancestor::*[.//button[@aria-label="More"]][1]');
  await cardEl.locator('button[aria-label="More"]').click(); await page.waitForTimeout(500);
  await page.getByRole('menuitem', { name: /Share for review|Copy review link/ }).click();
  await page.waitForTimeout(1200);
  const toastEl = page.locator('[role="status"], [role="alert"]').filter({ hasText: /link/i });
  log('toast:', (await toastEl.allInnerTexts()).join(' || ').replace(/\s+/g, ' '));
  log('clipboard:', await page.evaluate(() => navigator.clipboard.readText().catch((e) => 'clipboard: ' + e.message)));
  await shot('share-toast-public');
};
