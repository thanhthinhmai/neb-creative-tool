// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=pacing');
  await page.waitForTimeout(2500);
  const row = page.locator('tr').filter({ hasText: 'Remakes at once' });
  const inp = row.locator('input');
  await inp.fill('99');
  await row.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(1200);
  await shot('pacing-99');
  log('after 99:', await inp.inputValue(), '|', await row.innerText(), '|', await page.locator('body').innerText().then(t => t.slice(-200)));
  await inp.fill('3');
  await row.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(1200);
  log('after 3:', await row.innerText());
  await page.reload();
  await page.waitForTimeout(2500);
  const row2 = page.locator('tr').filter({ hasText: 'Remakes at once' });
  log('reload:', await row2.locator('input').inputValue(), await row2.innerText());
  await shot('pacing-saved');
  // Flow kind row: change wait to 25 and save
  const fr = page.locator('tr').filter({ hasText: 'Google Flow' }).filter({ has: page.locator('input') }).first();
  log('flow row', await fr.innerText(), await fr.locator('input').evaluateAll(e => e.map(x => x.value)));
};
