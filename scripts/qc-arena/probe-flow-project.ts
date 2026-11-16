/** Open the first "Creative Tool" project in Flow and print what its page says (no clicks on notices, no generation). */
import { attach } from '../../lib/browser/chrome';
(async () => {
  const { context } = await attach('flow');
  const page = await context.newPage();
  try {
    await page.goto('https://labs.google/fx/tools/flow', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForTimeout(6000);
    await page.mouse.click(165, 160);
    await page.waitForTimeout(10_000);
    const text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
    console.log('URL', page.url());
    for (const re of [/unusual activity[^.]*\./i, /try again later[^.]*\./i, /limit[^.]*\./i, /couldn.t generate[^.]*\./i, /failed[^.]*\./i]) { const m = re.exec(text); if (m) console.log('MATCH', m[0].slice(0, 200)); }
    console.log('TEXT', text.slice(0, 900));
    const shot = process.env.TEMP + '/flow-project.png';
    await page.screenshot({ path: shot });
    console.log('SHOT', shot);
  } finally {
    await page.close().catch(() => {});
    process.exit(0);
  }
})().catch((e) => { console.error('FAIL', e instanceof Error ? e.message : e); process.exit(1); });
