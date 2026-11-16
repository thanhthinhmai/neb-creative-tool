import { pool } from '../../lib/db';
(async () => {
  const r = await pool.query(process.argv[2]);
  console.log(JSON.stringify(r.rows, null, 1));
  await pool.end();
})();
