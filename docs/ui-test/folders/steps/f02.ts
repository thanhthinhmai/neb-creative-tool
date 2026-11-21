// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: '+ New folder' }).click();
  await page.waitForTimeout(500);
  await page.keyboard.type('UI test Spring sale');
  await shot('new-folder-dialog');
  await page.getByRole('button', { name: 'Make folder' }).last().click();
  await page.waitForTimeout(2000);
  log((await page.locator('main').innerText()).slice(0, 600));
  await shot('folder-made');
  // file the first video from its menu
  await page.goto('http://127.0.0.1:3210/videos');
  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'More' }).first().click();
  await page.waitForTimeout(400);
  await shot('video-menu');
  await page.getByRole('menuitem', { name: /Move to folder/ }).click();
  await page.waitForTimeout(600);
  await shot('move-dialog');
  log((await page.getByRole('dialog').innerText()).slice(0, 500));
  await page.getByRole('dialog').getByRole('button', { name: 'Move', exact: true }).click();
  await page.waitForTimeout(2500);
  await shot('after-move');
  log((await page.locator('main').innerText()).slice(0, 900));
};
