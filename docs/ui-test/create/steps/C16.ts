// @ts-nocheck
export default async ({ page, shot, log }) => {
  const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  log((t.match(/Auto-fix.{0,400}/) || [])[0]);
  log((t.match(/QC agent.{0,300}/g) || []).slice(0, 4));
  log((t.match(/Estimated.{0,60}/) || [])[0]);
};
