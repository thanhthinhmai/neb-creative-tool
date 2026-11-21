// @ts-nocheck
// B: Public URL back to this computer's own address (loopback): the static share panel says only this computer can open it.
export default async ({ page, shot, log }) => {
  const back = page.url();
  await page.goto('http://127.0.0.1:3210/settings?tab=webhooks'); await page.waitForTimeout(2500);
  const input = page.getByLabel('Public URL');
  await input.fill('http://127.0.0.1:3210');
  await input.locator('xpath=following::button[1]').click(); await page.waitForTimeout(1500);
  log('saved:', await input.inputValue());
  await page.goto(back); await page.waitForTimeout(2500);
  await page.locator('main button', { hasText: /Share for review/ }).first().click(); await page.waitForTimeout(1500);
  log('link:', await page.getByLabel('Review link').inputValue().catch(() => 'none'));
  log('panel:', (await page.getByLabel('Review link').locator('xpath=ancestor::div[2]').innerText().catch(() => '')).replace(/\s+/g, ' '));
  await shot('static-share-local');
};
