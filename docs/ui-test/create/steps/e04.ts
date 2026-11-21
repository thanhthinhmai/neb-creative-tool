// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.locator('main textarea').fill('Remove the last shot.');
  await page.getByRole('button', { name: 'Send' }).click();
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(3000);
    const t = await page.locator('main').innerText();
    if (!/Thinking|Working|…$/.test(t.slice(-300)) && i > 2) break;
  }
  await shot('ev-chat');
  const t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('Tell the editor')));
};
