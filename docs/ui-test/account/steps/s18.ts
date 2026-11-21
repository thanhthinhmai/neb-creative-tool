// @ts-nocheck
export default async ({ page, shot, log }) => {
  for (const name of ['uitest fake 2', 'uitest fake']) {
    const b = page.getByRole('button', { name: `More for ${name}`, exact: true });
    await b.scrollIntoViewIfNeeded();
    await b.click();
    await page.getByRole('menuitem', { name: 'Remove' }).click();
    await page.waitForTimeout(500);
    await shot('remove-confirm');
    const d = page.locator('[role=dialog], [role=alertdialog]').last();
    log(await d.innerText());
    await d.getByRole('button', { name: 'Remove' }).click();
    await page.waitForTimeout(1500);
  }
  await shot('keys-removed');
  const t = await page.locator('main').innerText();
  log('xai present:', t.includes('Grok video (xAI)'));
};
