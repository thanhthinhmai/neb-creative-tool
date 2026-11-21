// @ts-nocheck
export default async ({ page, shot, log }) => {
  const v = page.locator('main video').first();
  log('preview', await v.evaluate(async (e) => { await e.play().catch(() => {}); await new Promise(r => setTimeout(r, 1500)); return { src: e.currentSrc, dur: e.duration, t: e.currentTime, paused: e.paused }; }));
  await shot('ev-preview');
  await page.getByRole('button', { name: 'Render final' }).click();
  let last = '';
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(3000);
    const t = await page.locator('main').innerText();
    const m = (t.match(/(Render[^\n]*|Download[^\n]*|final[^\n]*)/gi) || []).join(' / ');
    if (m !== last) { log(i, m.slice(0, 300)); last = m; }
    if (/Download/i.test(m) && !/Rendering/i.test(m)) break;
  }
  await shot('ev-render');
  log('links', await page.locator('main a').evaluateAll(a => a.map(x => x.textContent.trim() + ' -> ' + x.getAttribute('href')).filter(s => /generated|download/i.test(s))));
  log('videos', await page.locator('main video').evaluateAll(vs => vs.map(e => e.currentSrc + ' ' + e.duration)));
};
