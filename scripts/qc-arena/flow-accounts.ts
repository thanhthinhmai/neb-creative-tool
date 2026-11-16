import { knownAccounts } from '../../lib/browser/known';
import { restNow } from '../../lib/accounts/health';
(async () => {
  for (const s of ['flow', 'grok', 'chatgpt'] as const) {
    for (const { account, known } of await knownAccounts(s)) {
      const r = restNow(`browser:${account}`);
      console.log(account, '| signedIn', known?.signedIn, '| email', known?.email ? known.email.replace(/^(.).*(@.*)$/, '$1***$2') : null, '| blocked', known?.blocked ?? null, '| rest', r ? `${new Date(r.until).toLocaleString()} ${r.reason}` : 'none', '| checked', known?.checkedAt ? new Date(known.checkedAt).toLocaleString() : null);
    }
  }
  process.exit(0);
})();
