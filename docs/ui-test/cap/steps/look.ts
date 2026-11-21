// @ts-nocheck
export default async ({ page, shot, log }) => {
  if (process.env.GO) { await page.goto(process.env.GO); await page.waitForTimeout(Number(process.env.W || 4000)); }
  const sel = process.env.SEL || 'body';
  log((await page.locator(sel).first().innerText()).slice(0, Number(process.env.N || 4000)));
  await shot(process.env.NAME || 'look');
};
