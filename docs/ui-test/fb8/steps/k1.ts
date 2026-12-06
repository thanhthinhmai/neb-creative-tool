// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/accounts?tab=keys');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1000);
  const body = await page.locator('main').innerText();
  log('has Gemini card: ' + /Gemini API \(Veo\)/.test(body) + ', has Flow API card: ' + /Google Flow API/.test(body));
  await shot('keys-tab');
  await page.getByText('Google Flow API').first().scrollIntoViewIfNeeded();
  await shot('keys-tab-flowapi');
};
