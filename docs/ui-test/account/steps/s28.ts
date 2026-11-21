// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.keyboard.press('Escape');
  await page.goto('http://127.0.0.1:3211/accounts?tab=keys');
  await page.waitForTimeout(2500);
  const sels = page.locator('main select');
  const n = await sels.count();
  log('selects', n, await sels.last().locator('option').allInnerTexts());
  const etsy = sels.last();
  await etsy.scrollIntoViewIfNeeded();
  const val = await etsy.locator('option').evaluateAll(os => os.find(o => /uitest/.test(o.textContent)).value);
  await etsy.selectOption(val);
  await page.waitForTimeout(1500);
  await shot('key-proxy-set');
  log(await page.locator('body').innerText().then(t => t.slice(-300)));
  await page.goto('http://127.0.0.1:3211/settings?tab=proxies');
  await page.waitForTimeout(2500);
  await shot('proxy-used');
  log(await page.locator('main').innerText().then(t => t.slice(t.indexOf('Proxy\n'), t.indexOf('Proxy\n') + 400)));
};
