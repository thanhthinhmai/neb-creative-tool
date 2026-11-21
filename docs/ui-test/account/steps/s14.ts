// @ts-nocheck
export default async ({ page, shot, log }) => {
  const d = page.locator('[role=dialog]');
  await d.locator('input[type=password]').fill('xai-FAKEKEYFORUITEST0000000000000000');
  await d.locator('input[placeholder^=Name]').fill('uitest fake');
  await d.getByRole('button', { name: 'Test and add' }).click();
  await shot('key-testing');
  await page.waitForTimeout(8000);
  await shot('key-tested');
  log(await d.innerText().catch(() => 'dialog closed'));
};
