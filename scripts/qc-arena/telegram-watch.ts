/**
 * Watch a QC arena log and send each new step to the Telegram chat set in
 * Settings › Notifications (only the timestamped step lines, batched per poll).
 *
 *   npx tsx --env-file=.env.local scripts/qc-arena/telegram-watch.ts docs/qc-arena/template-drive.log
 *
 * Also sends problems (lib: ./incidents.ts) once a minute. Stops after "report written" or a failed start.
 */
import { readFile, stat } from 'node:fs/promises';
import { readSettings } from '../../lib/notify';
import { checkIncidents } from './incidents';

const file = process.argv[2] ?? 'docs/qc-arena/template-drive.log';
const POLL_MS = 15_000;
const STEP = /^\[\d\d:\d\d:\d\d\] /;
const END = /report written|prepare failed|fork failed/;

/** The log's lines, in Vietnamese where they are fixed phrases. */
function vi(line: string): string {
  return line
    .replace(/preparing the base from template \S+ with the product of \S+/, 'Đang tạo run áo Rays từ template')
    .replace(/base (\S{8})\S*: waiting for its frames/, 'Base $1: đang vẽ khung chung')
    .replace('base at frame review: forking', 'Khung chung xong → chép thành 3 nhánh')
    .replace(/^app (\S{8})\S* agent (\S{8})\S* skill (\S{8})\S*$/, 'Run: app $1 · agent $2 · Claude $3')
    .replace(': start', ': bắt đầu')
    .replace('resting 5 min', 'Nghỉ 5 phút trước nhánh tiếp theo')
    .replace(/auto-fix (\w+), jobs (\d+), runner (\w+)/, (_m, s, j, r) => `auto-fix ${s}, đang chạy ${j} việc${r === 'run' ? ', agent/Claude đang làm' : ''}`)
    .replace(/finished: auto-fix (\w+)/, 'XONG (auto-fix $1)')
    .replace(/every account resting for 30 min — stopped this arm/, 'mọi tài khoản nghỉ 30 phút — dừng nhánh này, chuyển tiếp')
    .replace(/exporting (\S{8})\S* \(no export\)/, 'Xuất video cho run $1')
    .replace(/report written in (\S+)/, 'Báo cáo xong — video X/Y/Z ở $1, chờ bạn chấm mù');
}

async function send(text: string): Promise<void> {
  const s = readSettings();
  if (!s.telegram) throw new Error('Telegram is not set up in Settings › Notifications');
  const base = process.env.TELEGRAM_API_BASE ?? 'https://api.telegram.org';
  const r = await fetch(`${base}/bot${s.telegram.token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: s.telegram.chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`Telegram ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

(async () => {
  let seen = (await stat(file).catch(() => null)) ? (await readFile(file, 'utf8')).split('\n').length - 1 : 0;
  await send(`🧪 QC test (${process.env.TEST_NAME ?? 'áo Rays · template Dodgers Valenzuela 34'}): bắt đầu theo dõi — mỗi bước mới sẽ báo ở đây.`);
  for (let tick = 1; ; tick++) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const lines = (await readFile(file, 'utf8').catch(() => '')).split('\n');
    // Problems, once a minute.
    if (tick % 4 === 0) {
      const base = [...lines.join('\n').matchAll(/base run ([0-9a-f-]{36})/g)].pop()?.[1] ?? null;
      const dir = base ? `docs/qc-arena/${base.slice(0, 8)}` : null;
      const logs = [dir ? `${dir}/agent.log` : '', dir ? `${dir}/skill.log` : '', 'docs/qc-arena/template-agent.out', 'docs/qc-arena/template-skill.out'].filter(Boolean);
      const problems = await checkIncidents(base, logs).catch((err) => [`⚠️ Không kiểm tra được sự cố: ${err instanceof Error ? err.message.slice(0, 120) : err}`]);
      if (problems.length) await send(`🚨 QC test — sự cố\n${problems.join('\n')}`).catch((err) => console.error(err instanceof Error ? err.message : err));
    }
    const fresh = lines.slice(seen, lines.length - 1).filter((l) => STEP.test(l));
    seen = Math.max(seen, lines.length - 1);
    if (!fresh.length) continue;
    await send(`🧪 QC test\n${fresh.map(vi).join('\n')}`).catch((err) => console.error(err instanceof Error ? err.message : err));
    if (fresh.some((l) => END.test(l))) process.exit(0);
  }
})().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
