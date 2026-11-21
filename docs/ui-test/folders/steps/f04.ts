// @ts-nocheck
export default async ({ page, shot, log }) => {
  // bulk: tick cards 2 and 3, move to a new folder made in the dialog
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  const boxes = page.locator('article input[type=checkbox]');
  await boxes.nth(1).check(); await boxes.nth(2).check();
  await page.getByRole('button', { name: 'Move to folder' }).click();
  await page.waitForTimeout(500);
  await page.getByText('New folder…').click();
  await page.getByPlaceholder('Folder name').fill('UI test Bulk');
  await shot('bulk-dialog');
  await page.getByRole('button', { name: 'Make folder and move' }).click();
  await page.waitForTimeout(2500);
  await shot('bulk-done');
  // folders page
  await page.goto('http://127.0.0.1:3210/folders');
  await page.waitForTimeout(2500);
  log((await page.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 600));
  await shot('folders-two');
  // open the bulk folder
  await page.getByRole('link', { name: 'UI test Bulk' }).first().click();
  await page.waitForTimeout(3000);
  log(page.url());
  log((await page.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 700));
  await shot('folder-view');
};
