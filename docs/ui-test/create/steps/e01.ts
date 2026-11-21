// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/edit-video'); await page.waitForTimeout(3000);
  await shot('ev-home');
  log((await page.locator('main').innerText()).slice(0, 2000));
  log('inputs', await page.locator('main input, main textarea').evaluateAll(s => s.map(x => x.tagName + ':' + x.type + ':' + (x.placeholder || x.accept))));
};
