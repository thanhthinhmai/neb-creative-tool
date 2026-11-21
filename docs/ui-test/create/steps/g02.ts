// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=general'); await page.waitForTimeout(3000);
  const t = await page.locator('main').innerText();
  log(t.match(/(your|gpt|the|always|billed|start\+)[^\n]*· (set here|set at start-up|default|from \.env\.local)[^\n]*/g));
  log('selects', await page.locator('main select').evaluateAll(s => s.map(x => x.getAttribute('aria-label') + '=' + x.value)));
  await shot('general-after-fix');
};
