// @ts-nocheck
// Waits (reloading) until main text matches UNTIL regex or MAX seconds pass.
export default async ({ page, shot, log }) => {
  const re = new RegExp(process.env.UNTIL, 'i');
  const until = Date.now() + Number(process.env.MAX || 300) * 1000;
  let t = '';
  while (Date.now() < until) {
    t = await page.locator('main').innerText().catch(() => '');
    if (re.test(t)) break;
    await page.waitForTimeout(10000);
  }
  log('matched:', re.test(t));
  log(t.slice(0, Number(process.env.N || 3000)));
  await shot(process.env.NAME || 'wait');
};
