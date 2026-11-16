/**
 * Use the first Flow account until it fails, then switch on the next one.
 * Turns flow-2 off now; every 30 s checks the first account; once Flow flags it
 * (unusual activity), signs it out or it runs out of credits, turns flow-2 on and
 * says so on Telegram. Stops after the test's "report written" line.
 *
 *   npx tsx --env-file=.env.local scripts/qc-arena/flow-switch.ts docs/qc-arena/template2-drive.log
 */
import { readFile } from 'node:fs/promises';
import { blockedReason, setOff } from '../../lib/accounts/health';
import { knownAccounts } from '../../lib/browser/known';
import { readSettings } from '../../lib/notify';

const log = process.argv[2] ?? 'docs/qc-arena/template2-drive.log';
const FIRST = 'browser:flow';
const NEXT = 'browser:flow-2';

async function say(text: string) {
  const s = readSettings();
  if (!s.telegram) return;
  await fetch(`https://api.telegram.org/bot${s.telegram.token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: s.telegram.chatId, text }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {});
}

(async () => {
  setOff(NEXT, true);
  console.log(new Date().toLocaleTimeString(), 'flow-2 off; watching flow');
  for (;;) {
    await new Promise((r) => setTimeout(r, 30_000));
    if (/report written/.test(await readFile(log, 'utf8').catch(() => ''))) {
      console.log('test finished; flow-2 left as is');
      process.exit(0);
    }
    const why = blockedReason(FIRST);
    const known = (await knownAccounts('flow')).find((k) => k.account === 'flow')?.known;
    // Waiting out its pace is normal; a flag, sign-out or empty credits is the switch.
    const failed = (why && why.kind !== 'pace') || known?.blocked || known?.signedIn === false;
    if (!failed) continue;
    const reason = why?.reason ?? known?.blocked?.message ?? 'signed out';
    setOff(NEXT, false);
    console.log(new Date().toLocaleTimeString(), 'flow failed:', reason, '→ flow-2 on');
    await say(`🔁 Flow 1 lỗi (${reason}) → đã chuyển sang tài khoản Flow 2. Test chạy tiếp, nhịp vẫn chậm.`);
    process.exit(0);
  }
})().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
