// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: 'New API key' }).click();
  await page.waitForTimeout(700);
  await shot('new-key-dialog');
  log(await page.locator('[role=dialog]').innerText().catch(() => 'no dialog'));
};
