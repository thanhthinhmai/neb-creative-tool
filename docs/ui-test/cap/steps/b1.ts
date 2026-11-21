// @ts-nocheck
const ids = ['a7834a1d-27cc-4839-a73d-702e9a7abddb', '94dc71d0-98af-4438-b50e-5b631523d1cc', 'ec67ebe2-e1c0-4ac3-a35e-926d3ff641fe'];
export default async ({ page, shot, log }) => {
  for (const id of ids) {
    for (const p of ['runs', 'editor']) {
      await page.goto(`http://127.0.0.1:3210/${p}/${id}`);
      await page.waitForTimeout(5000);
      const t = await page.locator('body').innerText();
      log(`--- ${p}/${id.slice(0, 8)}:`, t.replace(/\s+/g, ' ').slice(0, 500));
      await shot(`b1-${p}-${id.slice(0, 8)}`);
    }
  }
  await page.goto('http://127.0.0.1:3210/videos');
  await page.waitForTimeout(4000);
  log('--- videos:', (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 600));
  await shot('b1-videos');
};
