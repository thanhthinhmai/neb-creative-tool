// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /^Actions for UI test/ }).click();
  await page.waitForTimeout(500);
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.waitForTimeout(500);
  const d = page.getByRole('dialog'); log('dialog:', (await d.innerText()).replace(/\s+/g, ' '));
  await shot('cw-delete-confirm');
  await d.getByRole('button', { name: 'Delete' }).click();
  await page.waitForTimeout(2000);
  log((await page.locator('main').innerText()).slice(0, 400));
  await shot('cw-deleted');
};
