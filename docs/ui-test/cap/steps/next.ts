// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /Next/ }).last().click();
  await page.waitForTimeout(Number(process.env.W || 4000));
  log((await page.locator('main').innerText()).slice(0, Number(process.env.N || 5000)));
  await shot(process.env.NAME || 'next');
};
