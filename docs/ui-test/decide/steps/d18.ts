// @ts-nocheck
// E: Copywriter tool steps (FLO=mock runs the real grounding tools): finished steps drop their "…".
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/login'); await page.waitForTimeout(1500);
  if (page.url().includes('/login')) {
    const inputs = page.locator('input');
    await inputs.nth(0).fill('uitest'); await inputs.nth(1).fill('uitest-pass-123'); await page.keyboard.press('Enter');
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
  }
  await page.goto('http://127.0.0.1:3210/copywriter'); await page.waitForTimeout(3000);
  await page.getByPlaceholder(/Tell the AI Copywriter/).fill('UI test: three hooks for a water bottle');
  await page.getByRole('button', { name: /^Send/ }).click().catch(async () => { await page.keyboard.press('Enter'); });
  await page.waitForTimeout(600);
  await shot('copy-working');
  await page.getByText('Remove FLO=mock').first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  const chips = await page.locator('main span.rounded-full').allInnerTexts();
  log('chips:', JSON.stringify(chips));
  await shot('copy-done');
};
