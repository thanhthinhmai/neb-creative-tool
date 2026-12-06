// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: 'New API key' }).click();
  await page.waitForTimeout(800);
  const dlg = page.locator('[role=dialog]').last();
  log('dialog: ' + (await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 900));
  await shot('new-api-key');
};
