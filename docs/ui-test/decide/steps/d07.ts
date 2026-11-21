// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/static'); await page.waitForTimeout(2500);
  log((await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 1200));
  log('inputs', await page.locator('main input').evaluateAll(s => s.map(x => x.type + ':' + (x.accept || x.placeholder || ''))));
  log('buttons', await page.locator('main button').evaluateAll(s => s.map(x => x.innerText.trim()).filter(Boolean)));
  await shot('static');
};
