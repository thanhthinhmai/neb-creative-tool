// @ts-nocheck
export default async ({ page, shot, log }) => {
  const m = page.locator('main');
  await m.getByLabel('User name').fill('uitest-member');
  await m.getByLabel('Password').fill('short');
  await m.getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForTimeout(1200);
  await shot('add-user-short');
  log((await page.locator('body').innerText()).slice(-400));
  await m.getByLabel('Password').fill('member-pass-123');
  await m.getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForTimeout(1500);
  await shot('user-added');
  log((await m.innerText()).split('Actions')[1]);
};
