// @ts-nocheck
export default async ({ page, shot, log }) => {
  const box = page.getByLabel('Clips at once per Flow account');
  await box.click();
  await box.press('Control+a');
  await box.pressSequentially('30');
  log('value typed: ' + (await box.inputValue()));
  log('warn shown: ' + (await page.getByText('Above 5:').count()));
  await shot('pacing-30-warn');
  const row = page.locator('tr', { has: box });
  await row.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(1500);
  await page.reload();
  await page.waitForLoadState('networkidle');
  const box2 = page.getByLabel('Clips at once per Flow account');
  log('after reload: ' + (await box2.inputValue()));
  const row2 = page.locator('tr', { has: box2 });
  log('row text: ' + (await row2.innerText()).replace(/\s+/g, ' ').slice(-80));
  await box2.scrollIntoViewIfNeeded();
  await shot('pacing-30-saved');
  // API row: 150
  const api = page.getByLabel('Clips at once per API service');
  await api.click(); await api.press('Control+a'); await api.pressSequentially('150');
  await page.locator('tr', { has: api }).getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(1500);
  log('api after save: ' + (await page.getByLabel('Clips at once per API service').inputValue()));
  // reset flow row
  await page.locator('tr', { has: page.getByLabel('Clips at once per Flow account') }).getByRole('button', { name: 'Reset' }).click();
  await page.waitForTimeout(1500);
  log('flow after reset: ' + (await page.getByLabel('Clips at once per Flow account').inputValue()));
  await shot('pacing-after-reset');
};
