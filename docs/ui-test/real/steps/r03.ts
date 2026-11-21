// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/copywriter'); await page.waitForTimeout(4000);
  log((await page.locator('body').innerText()).slice(0, 2500));
  log('buttons', (await page.getByRole('button').allInnerTexts()).map(s=>s.replace(/\s+/g,' ')).join(' | ').slice(0,1500));
  log('inputs', await page.locator('textarea, input').evaluateAll(s => s.map(x => x.tagName + ':' + x.type + ':' + (x.placeholder || x.accept))));
  await shot('copywriter');
};
