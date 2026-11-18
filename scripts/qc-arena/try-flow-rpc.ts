// Free check of the Flow API path on one account: the in-page batchexecute call (nzlxg = credits/plan).
//   npx tsx --env-file=.env.local scripts/qc-arena/try-flow-rpc.ts <account> [rpc] [argsJson]
import { attach, type BrowserAccount } from '../../lib/browser/chrome';
import { rpc } from '../../lib/browser/flowApi';
(async () => {
  const [account, id = 'nzlxg', args = '[]'] = process.argv.slice(2) as [BrowserAccount, string, string];
  const { browser, context } = await attach(account);
  const page = context.pages().find((p) => p.url().includes('/project/'));
  if (!page) throw new Error('no Flow project tab open');
  console.log(account, id, JSON.stringify(await rpc(page, id, JSON.parse(args))).slice(0, 1500));
  await browser.close();
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
