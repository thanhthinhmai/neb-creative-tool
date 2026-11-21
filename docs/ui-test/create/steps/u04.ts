// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Next/ }).click(); await page.waitForTimeout(2500);
  await shot('u-step5');
  log((await page.locator('main').innerText()).slice(0, 2500));
  // image model picker
  const pickers = page.locator('main button').filter({ hasText: /Default ·/ });
  log('pickers', await pickers.count());
  await pickers.first().click(); await page.waitForTimeout(800);
  await shot('u-imagemodel-open');
  log('opts', (await page.locator('[role=listbox], [role=menu], [role=dialog]').allInnerTexts()).join(' | ').slice(0, 1500));
  await page.keyboard.press('Escape');
};
