// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/folders');
  await page.waitForTimeout(2500);
  // rename Bulk to the other folder's name: refused
  await page.locator('article').first().getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.waitForTimeout(400);
  const input = page.getByRole('dialog').locator('input');
  await input.fill('ui test spring sale');
  await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click();
  await page.waitForTimeout(1200);
  await shot('rename-dup');
  log('toast: ' + (await page.locator('[role=status], [role=alert]').allInnerTexts()).join(' / '));
  await input.fill('UI test Bulk renamed');
  await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click();
  await page.waitForTimeout(2000);
  // delete it
  await page.locator('article').first().getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Delete folder' }).click();
  await page.waitForTimeout(500);
  log((await page.getByRole('dialog').innerText()).replace(/\n+/g, ' | '));
  await shot('delete-confirm');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete folder' }).click();
  await page.waitForTimeout(2500);
  log((await page.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 400));
  await page.goto('http://127.0.0.1:3210/videos?folder=none');
  await page.waitForTimeout(2500);
  log('none view: ' + (await page.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 300));
  await shot('none-view');
};
