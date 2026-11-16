/** Screenshot every open Flow tab (read only). */
import { attach } from '../../lib/browser/chrome';
(async () => {
  const { context } = await attach((process.argv[2] ?? 'flow') as never);
  let k = 0;
  for (const p of context.pages()) {
    const text = (await p.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
    const shot = `${process.env.TEMP}/${process.argv[2] ?? 'flow'}-tab-${k++}.png`;
    await p.screenshot({ path: shot }).catch(() => {});
    console.log(p.url(), '|', /unusual activity/i.test(text) ? 'UNUSUAL' : '', '|', text.slice(-400), '|', shot);
  }
  process.exit(0);
})().catch((e) => { console.error('FAIL', e instanceof Error ? e.message : e); process.exit(1); });
