// @ts-nocheck
export default async ({ page, shot, log }) => {
  const clone = page.getByRole('button', { name: /Clone it/ });
  await clone.scrollIntoViewIfNeeded();
  await shot('st-clone-btn');
  const box = await clone.evaluate(b => b.parentElement.parentElement.innerText);
  log('near button:', box.slice(0, 400));
  await page.getByPlaceholder('Product name').fill('UI Test Static Bottle');
  await page.waitForTimeout(400);
  log('clone disabled w/ name', await clone.isDisabled());
  await clone.click();
  await page.waitForTimeout(4000);
  await shot('st-clone-started');
  for (let i = 0; i < 30; i++) {
    const t = await page.locator('main').innerText();
    if (!/queued|Cloning|Reading|working|Designing|Rendering/i.test(t)) break;
    await page.waitForTimeout(4000);
  }
  await shot('st-clone-done');
  log(page.url(), (await page.locator('main').innerText()).slice(0, 1500));
};
