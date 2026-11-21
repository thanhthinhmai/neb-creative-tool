// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=users'); await page.waitForTimeout(2000);
  const m = page.locator('main');
  await page.getByRole('button', { name: 'Add user' }).click();
  await m.getByLabel('User name').fill('uitest-member2');
  await m.getByLabel('Password').fill('member-pass-123');
  await m.getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForTimeout(1200);
  log((await page.locator('body').innerText()).match(/uitest-member2 added[^\n]+/)?.[0]);
  await page.getByRole('button', { name: /uitest-member2/ }).last().click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await page.locator('[role=dialog], [role=alertdialog]').last().getByRole('button', { name: 'Remove' }).click();
  await page.waitForTimeout(1200);
  log((await m.innerText()).split('Actions')[1]);
};
