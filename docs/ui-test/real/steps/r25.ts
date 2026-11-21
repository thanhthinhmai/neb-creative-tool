// @ts-nocheck
export default async ({ page, shot, log }) => {
  const img = page.locator('main img').filter({ hasNot: page.locator('xx') });
  log('imgs', await page.locator('main img').evaluateAll(s => s.map(x => x.getAttribute('src')).slice(0, 8)));
  await page.getByText('Shot 1').last().scrollIntoViewIfNeeded();
  await shot('vsl-frame');
};
