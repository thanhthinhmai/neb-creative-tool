// Test every proxy assigned to a browser account (exit IP, country, speed) — reads only, prints masked urls.
//   npx tsx --env-file=.env.local scripts/qc-arena/proxy-check.ts
import { listProxies, maskProxy, testProxy } from '../../lib/proxy/proxy';
(async () => {
  const { proxies, assign } = listProxies();
  for (const p of proxies) {
    const who = Object.entries(assign).filter(([, id]) => id === p.id).map(([a]) => a).join(', ') || '(unassigned)';
    const r = await testProxy(p.id).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
    console.log(`${maskProxy(p.url)} [${p.name ?? ''}] → ${who}: ${JSON.stringify(r)}`);
  }
  process.exit(0);
})().catch((e) => { console.error('FAIL', e instanceof Error ? e.message : e); process.exit(1); });
