/** One message to the Telegram chat of Settings › Notifications: npx tsx --env-file=.env.local scripts/qc-arena/tg-say.ts "<text>" */
import { readSettings } from '../../lib/notify';
(async () => {
  const s = readSettings();
  if (!s.telegram) throw new Error('Telegram is not set up');
  const r = await fetch(`https://api.telegram.org/bot${s.telegram.token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: s.telegram.chatId, text: process.argv[2] }) });
  console.log(r.status);
})();
