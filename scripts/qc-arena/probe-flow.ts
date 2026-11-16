import { attach } from '../../lib/browser/chrome';
(async () => {
  const { context } = await attach('flow');
  const page = await context.newPage();
  try {
    await page.goto(process.argv[2] || 'https://labs.google/fx/tools/flow', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForTimeout(8000);
    const text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
    console.log('URL', page.url());
    console.log('UNUSUAL', /unusual activity/i.test(text), '| SIGN-IN', /sign in/i.test(text));
    console.log('TEXT', text.slice(0, 700));
    const shot = process.env.TEMP + '/flow-probe.png';
    await page.screenshot({ path: shot });
    console.log('SHOT', shot);
  } finally {
    await page.close().catch(() => {});
    process.exit(0);
  }
})().catch((e) => { console.error('FAIL', e instanceof Error ? e.message : e); process.exit(1); });
