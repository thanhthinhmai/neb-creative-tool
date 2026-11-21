// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByText("Show the provider's message").click(); await page.waitForTimeout(800);
  const t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('The provider'), t.indexOf('The provider') + 800));
  await page.getByText("The provider’s server failed").scrollIntoViewIfNeeded().catch(()=>{});
  await shot('s-provider-msg');
};
