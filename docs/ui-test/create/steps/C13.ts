// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/create?project=77afe22d-d00c-477b-8367-febeffcb5672'); await page.waitForTimeout(3000);
  for (let i = 0; i < 4; i++) { const t = await page.locator('main').innerText(); if (/Image model/.test(t)) break; await page.getByRole('button', { name: /^Next/ }).click(); await page.waitForTimeout(1500); }
  const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  log(t.match(/Image model.{0,200}/)?.[0], '||', t.match(/Frames\s.{0,120}Total \S+/)?.[0]);
  await page.getByRole('button', { name: /Create video/ }).click();
  await page.waitForURL(/\/runs\//, { timeout: 60000 });
  log(page.url());
  await page.waitForTimeout(3000);
  await shot('C-run-started');
};
