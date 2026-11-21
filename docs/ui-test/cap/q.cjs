// Read-only SQL against the cap copy's database: node docs/ui-test/cap/q.cjs "select ..."
const fs = require('fs'), os = require('os'), path = require('path');
const { Client } = require('pg');
const base = path.join(os.tmpdir(), 'ct-uitest', 'cap', 'data');
const log = fs.readFileSync(path.join(base, 'logs', 'desktop.log'), 'utf8');
const port = [...log.matchAll(/database on 127\.0\.0\.1:(\d+)/g)].pop()[1];
const pw = fs.readFileSync(path.join(base, 'db', 'password'), 'utf8').trim();
(async () => {
  const c = new Client({ connectionString: `postgres://creative:${encodeURIComponent(pw)}@127.0.0.1:${port}/creative` });
  await c.connect();
  await c.query('set default_transaction_read_only = on');
  const r = await c.query(process.argv[2]);
  console.log(JSON.stringify(r.rows, null, process.env.PRETTY ? 2 : 0).slice(0, Number(process.env.N || 20000)));
  await c.end();
})();
