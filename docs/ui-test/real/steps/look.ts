// @ts-nocheck
export default async ({ page, shot, log }) => {
  if (process.env.GO) { await page.goto(process.env.GO); await page.waitForTimeout(4000); }
  log((await page.locator('main').innerText()).slice(0, Number(process.env.N || 4000)));
  await shot(process.env.NAME || 'look');
};
