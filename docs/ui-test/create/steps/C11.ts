// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('tab', { name: /Visual brief/ }).or(page.getByRole('button', { name: /Visual brief/ })).first().click(); await page.waitForTimeout(1500);
  await shot('C-vsl-brief');
  const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  log(t.slice(0, 2500));
  log(await page.locator('main button').evaluateAll(x => x.map(e => e.textContent.trim().slice(0, 40)).filter(Boolean).join(' | ')));
};
