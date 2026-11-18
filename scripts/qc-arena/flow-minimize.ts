// Move the job Chrome windows that are open now — Flow, ChatGPT, Grok — off the screen (chrome.ts
// placeWindows; attach() does it at every job), and check Flow still answers from there (a free call: credits).
//   npx tsx --env-file=.env.local scripts/qc-arena/flow-minimize.ts [show]   (show: bring them back on the screen)
import { chromium } from 'playwright-core';
import { accountInfo, chromeIsUp, placeWindows, type BrowserAccount } from '../../lib/browser/chrome';
import { knownAccounts } from '../../lib/browser/known';
import { account as flowAccount } from '../../lib/browser/flowApi';

const debugUrl = (account: BrowserAccount) => `http://127.0.0.1:${accountInfo(account).port}`;
(async () => {
  const where = process.argv[2] === 'show' ? 'show' : 'hide';
  const all = [...(await knownAccounts('flow')), ...(await knownAccounts('chatgpt')), ...(await knownAccounts('grok'))];
  for (const { account } of all) {
    const acc = account as BrowserAccount;
    if (!(await chromeIsUp(acc))) { console.log(account, 'not running'); continue; }
    const browser = await chromium.connectOverCDP(debugUrl(acc), { timeout: 10_000 }).catch((e: Error) => (console.log(account, 'could not attach:', e.message.split(/\r?\n/)[0]), null));
    if (!browser) continue;
    await placeWindows(browser, where);
    const page = accountInfo(acc).service === 'flow' ? browser.contexts()[0]?.pages().find((p) => p.url().includes('/project/')) : undefined;
    const check = page ? ` — Flow answers: ${JSON.stringify(await flowAccount(page).catch((e) => `error: ${e.message}`))}` : '';
    console.log(`${accountInfo(acc).name}: windows ${where === 'hide' ? 'off the screen' : 'on the screen'}${check}`);
    await browser.close();
  }
  process.exit(0);
})().catch((e) => { console.error('FAIL', e instanceof Error ? e.message : e); process.exit(1); });
