// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/accounts?tab=keys'); await page.waitForTimeout(2000);
  await page.getByRole('button', { name: 'New API key' }).click();
  const d = page.locator('[role=dialog]');
  await d.getByText('Grok video (xAI)').click();
  await d.locator('input[type=password]').fill('xai-FAKEKEYFORUITEST0000000000000000');
  await d.getByRole('button', { name: 'Test and add' }).click();
  await page.waitForTimeout(6000);
  await shot('xai-fake-refused');
  log(await d.innerText().catch(() => 'dialog closed'));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  log('xai card present:', (await page.locator('main').innerText()).includes('Grok video (xAI)\n'));
};
