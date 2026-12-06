// @ts-nocheck
export default async ({ page, shot, log }) => {
  const dlg = () => page.locator('[role=dialog]').last();
  await page.waitForTimeout(800);
  await dlg().getByText('Google Flow API').first().click();
  await page.waitForTimeout(800);
  await shot('flowapi-form');
  log('form: ' + (await dlg().innerText()).replace(/\s+/g, ' ').slice(0, 600));
  await dlg().getByLabel('API key').fill('good-key');
  await dlg().getByRole('button', { name: 'Test and add' }).click();
  await page.waitForTimeout(3000);
  log('no base: ' + (await dlg().innerText()).replace(/\s+/g, ' ').slice(-200));
  await shot('flowapi-no-base');
  await dlg().getByLabel('Base URL').fill('http://127.0.0.1:4599/v1/videos/generations');
  await dlg().getByLabel('API key').fill('wrong-key');
  await dlg().getByRole('button', { name: 'Test and add' }).click();
  await page.waitForTimeout(3000);
  log('wrong key: ' + (await dlg().innerText()).replace(/\s+/g, ' ').slice(-160));
  await dlg().getByLabel('API key').fill('good-key');
  await dlg().getByLabel('Name').fill('mock service');
  await dlg().getByRole('button', { name: 'Test and add' }).click();
  await page.waitForTimeout(3000);
  log('dialogs open: ' + (await page.locator('[role=dialog]').count()));
  await page.getByText('Google Flow API').first().scrollIntoViewIfNeeded();
  await shot('flowapi-added');
  const card = page.locator('section, div').filter({ hasText: /^Google Flow API/ }).first();
  log('main has flowapi key: ' + /mock service/.test(await page.locator('main').innerText()) + ' host shown: ' + /127\.0\.0\.1:4599/.test(await page.locator('main').innerText()));
};
