// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.waitForTimeout(1000);
  log(page.url(), await page.evaluate(() => [innerWidth, innerHeight]));
  await shot('wizard-1');
  log(await page.locator('body').innerText());
  log(await page.locator('input, button, select').evaluateAll(els => els.map(e => `${e.tagName} ${e.type} ${e.id} ${e.name} ${(e.textContent||'').trim().slice(0,40)} ${e.checked ?? ''} vis=${!!e.offsetParent}`)));
};
