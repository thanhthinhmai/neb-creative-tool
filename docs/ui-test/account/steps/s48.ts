// @ts-nocheck
import path from 'node:path';
export default async ({ page, shot, log }) => {
  const m = page.locator('main');
  if (!(await m.locator('input[aria-label="Backup file"]').count())) await m.getByRole('button', { name: 'Restore from file' }).click();
  await page.waitForTimeout(400);
  await m.locator('input[aria-label="Backup file"]').setInputFiles(path.resolve('docs/ui-test/account/downloads/creative-tool-accounts-2026-11-20.ctbackup'));
  await m.locator('input[type=password]').first().fill('wrong-password');
  log(await m.locator('button:visible').allInnerTexts().then(b => b.slice(-6)));
  await m.getByRole('button', { name: /Open|Check|Look inside|Read/ }).last().click();
  await page.waitForTimeout(2000);
  await shot('restore-wrong-pw');
  let t = await m.innerText();
  log(t.slice(t.indexOf('Accounts and settings'), t.indexOf('Copies of accounts')));
  await m.locator('input[type=password]').first().fill('backup-pass-1');
  await m.getByRole('button', { name: /Open|Check|Look inside|Read/ }).last().click();
  await page.waitForTimeout(2000);
  await shot('restore-preview');
  t = await m.innerText();
  log(t.slice(t.indexOf('Accounts and settings'), t.indexOf('Copies of accounts')));
};
