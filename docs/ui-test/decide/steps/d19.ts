// @ts-nocheck
// The Copywriter rail no longer lists the Edit video project's chat; the Edit video page still has its chat.
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/login'); await page.waitForTimeout(1500);
  if (page.url().includes('/login')) {
    const inputs = page.locator('input');
    await inputs.nth(0).fill('uitest'); await inputs.nth(1).fill('uitest-pass-123'); await page.keyboard.press('Enter');
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
  }
  await page.goto('http://127.0.0.1:3210/copywriter'); await page.waitForTimeout(3000);
  const rail = await page.locator('body').innerText();
  log('rail has Edit chat:', rail.includes('Edit · UI test decide edit'), '| has UI test chat:', rail.includes('UI test: three hooks'));
  await shot('copy-rail');
  await page.goto('http://127.0.0.1:3210/edit-video/cd87084e-1ff0-4716-8f59-81227112b56f'); await page.waitForTimeout(3000);
  log('edit page chat box:', await page.getByPlaceholder(/Drop shot 3/).count());
  await shot('edit-page');
};
