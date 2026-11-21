// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole('button', { name: 'New account' }).click();
  await page.waitForTimeout(600);
  await shot('new-account');
  log(await page.locator('[role=dialog]').innerText());
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  log('dialog after esc', await page.locator('[role=dialog]').count());
  await page.getByText('Plans', { exact: true }).click();
  await page.waitForTimeout(1500);
  const hist = page.getByRole('button', { name: 'History' }).first();
  await hist.click();
  await page.waitForTimeout(1000);
  await shot('history');
  log(await page.locator('[role=dialog]').innerText().catch(() => 'no dialog'));
  await page.keyboard.press('Escape');
};
