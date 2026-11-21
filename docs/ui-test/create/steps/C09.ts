// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Generate/ }).first().click(); await page.waitForTimeout(1500);
  await shot('C-editor-generate');
  const d = page.getByRole('dialog');
  log((await d.innerText().catch(() => 'no dialog')).replace(/\s+/g, ' ').slice(0, 1500));
  await page.keyboard.press('Escape');
};
