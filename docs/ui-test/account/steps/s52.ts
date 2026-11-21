// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.reload(); await page.waitForTimeout(2500);
  const m = page.locator('main');
  let t = await m.innerText();
  log(t.slice(t.indexOf('Change'), t.indexOf('Accounts and settings')));
  await m.getByRole('button', { name: /^Delete creative-.*before-restore/ }).first().click();
  await page.waitForTimeout(500);
  const d = page.locator('[role=dialog], [role=alertdialog]').last();
  log(await d.innerText());
  await d.getByRole('button', { name: 'Delete' }).last().click();
  await page.waitForTimeout(1500);
  t = await m.innerText();
  log(t.slice(t.indexOf('Change'), t.indexOf('Accounts and settings')));
  await page.goto('http://127.0.0.1:3211/settings?tab=worker'); await page.waitForTimeout(2500);
  log((await m.innerText()).split('Licenses')[1].slice(0, 200));
};
