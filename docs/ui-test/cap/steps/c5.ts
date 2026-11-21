// @ts-nocheck
export default async ({ page, shot, log }) => {
  const which = process.env.WHICH || 'Image model';
  const box = page.getByText(which, { exact: true }).locator('xpath=following::*[self::button or self::select][1]');
  log('tag', await box.evaluate((e) => e.tagName));
  if ((await box.evaluate((e) => e.tagName)) === 'SELECT') {
    log(await box.locator('option').allInnerTexts());
  } else {
    await box.click(); await page.waitForTimeout(1000);
    log((await page.locator('[role="listbox"], [role="menu"], [role="dialog"]').first().innerText().catch(() => 'no popup')).slice(0, 4000));
    await shot('c5-' + which);
  }
};
