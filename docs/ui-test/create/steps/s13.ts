// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Review frames first/ }).click();
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(1000);
    if (/\/runs\//.test(page.url()) && /Stop run/.test(await page.locator('main').innerText())) break;
  }
  log(page.url());
  await shot('s-run');
  log((await page.locator('main').innerText()).slice(0, 1200));
  page.once('dialog', (d) => { log('dialog:', d.message()); d.accept(); });
  await page.getByRole('button', { name: 'Stop run' }).click();
  await page.waitForTimeout(1500);
  await shot('s-stop-confirm');
  const confirm = page.getByRole('dialog');
  if (await confirm.count()) { log('modal:', await confirm.innerText()); await confirm.getByRole('button', { name: /Stop|Yes|Confirm/ }).last().click(); }
  await page.waitForTimeout(5000);
  await shot('s-stopped');
  log('----', (await page.locator('main').innerText()).slice(0, 1500));
};
