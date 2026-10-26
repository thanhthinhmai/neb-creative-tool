/**
 * Prove the database layer FAILS instead of hanging. Run: npm run verify:db
 *
 * This exists because of a specific outage shape that no other test catches: a
 * pool with no deadlines hands out sockets to a server that is gone, the query
 * never settles, and a Server Component awaiting it hangs forever. Nothing
 * throws, so no `try/catch`, no `error.tsx`, and no `catchError` boundary ever
 * runs — the page simply never renders. /vsl sat there for over two minutes
 * while /static answered in 100ms.
 *
 * A hang is not an error, so the only defence is a deadline. These checks
 * assert the deadlines exist and that they actually fire.
 *
 * Deliberately runs WITHOUT a database: it points at a port nothing listens on,
 * which is exactly the condition being guarded against.
 */
import { lookup } from 'node:dns/promises';
import { Pool } from 'pg';
import { pool, describeDbError, pinToIpv4Loopback } from '../lib/db';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

/** A port nothing is listening on, so every connection is refused immediately. */
const DEAD_URL = 'postgres://nobody:nobody@127.0.0.1:59999/nothing';

async function main() {
  // ── The host must resolve to ONE address family ──────────────────────────
  //
  // This is the check that matters most, because the bug it guards is silent.
  // A host resolving to both ::1 and 127.0.0.1 makes Node connect to both in
  // parallel; when the database is down and both refuse, Node builds the
  // combined AggregateError from a null list and THROWS inside the constructor,
  // on an internal socket tick. The query promise then never settles at all, so
  // no deadline below can save it and no `try/catch` can see it — the page just
  // hangs. Pinning the host to one family is what keeps failures catchable.
  console.log('\n── connection host cannot trigger a parallel connect ──');

  console.log(`  ${pinToIpv4Loopback('postgres://u:p@localhost:5433/db')}`);
  check(
    'localhost is rewritten to 127.0.0.1',
    new URL(pinToIpv4Loopback('postgres://u:p@localhost:5433/db')).hostname === '127.0.0.1',
  );
  check(
    'a real hostname is left alone',
    new URL(pinToIpv4Loopback('postgres://u:p@db.example.com:5432/db')).hostname === 'db.example.com',
  );
  check(
    'a non-URL connection string is returned untouched',
    pinToIpv4Loopback('host=/var/run/pg dbname=creative') === 'host=/var/run/pg dbname=creative',
  );

  // pg keeps the connection string as given; `options.host` is empty when the
  // pool was built from one. Reading `host` here would resolve "" and pass
  // vacuously, so parse the string the pool is actually going to dial.
  const poolOpts = pool.options as unknown as Record<string, unknown>;
  const host =
    String(poolOpts.host ?? '') ||
    (() => {
      try {
        return new URL(String(poolOpts.connectionString ?? '')).hostname;
      } catch {
        return '';
      }
    })();

  check('the pool host could be determined', host.length > 0, host || '(none)');

  const addrs = await lookup(host, { all: true }).catch(() => []);
  const families = new Set(addrs.map((a) => a.family));
  check(
    'the pool host resolves to exactly one address family',
    addrs.length > 0 && families.size === 1,
    `${host} -> ${addrs.map((a) => `${a.address} (IPv${a.family})`).join(', ') || 'unresolved'}`,
  );

  console.log('\n── pool is configured with deadlines ──');

  const opts = pool.options as unknown as Record<string, unknown>;
  for (const key of ['connectionTimeoutMillis', 'idleTimeoutMillis', 'query_timeout'] as const) {
    const v = opts[key];
    check(
      `${key} is set`,
      typeof v === 'number' && Number.isFinite(v) && v > 0,
      String(v ?? 'unset'),
    );
  }

  // pg emits idle-client errors on the pool. EventEmitter rethrows an 'error'
  // event with no listener as an uncaught exception, killing the process.
  check(
    "pool has an 'error' listener so a dead idle client cannot kill the process",
    pool.listenerCount('error') > 0,
    `${pool.listenerCount('error')} listener(s)`,
  );

  console.log('\n── a dead server rejects, and does so quickly ──');

  const dead = new Pool({
    connectionString: DEAD_URL,
    connectionTimeoutMillis: 5_000,
    query_timeout: 20_000,
  });
  dead.on('error', () => {});

  const budgetMs = 15_000;
  const t0 = Date.now();

  // The outcome comes out of the race itself rather than being assigned from
  // inside callbacks: "never settled" has to be a value the checks can read.
  type Outcome = { state: 'resolved' | 'rejected' | 'timed-out'; err: unknown };
  const outcome = await Promise.race<Outcome>([
    dead.query('select 1').then(
      () => ({ state: 'resolved', err: undefined }),
      (err: unknown) => ({ state: 'rejected', err }),
    ),
    new Promise<Outcome>((r) =>
      setTimeout(() => r({ state: 'timed-out', err: undefined }), budgetMs),
    ),
  ]);
  const elapsed = Date.now() - t0;

  check(
    'a query against a dead server rejects rather than hanging',
    outcome.state === 'rejected',
    `${outcome.state} after ${elapsed}ms`,
  );
  check(
    `it rejects inside the ${budgetMs / 1000}s budget`,
    outcome.state === 'rejected' && elapsed < budgetMs,
    `${elapsed}ms`,
  );

  console.log('\n── the reason is legible ──');

  const described = describeDbError(outcome.err);
  console.log(`  describeDbError -> "${described}"`);
  check('a reason is produced', described.length > 0);
  check(
    'it is not drizzle\'s SQL dump',
    !described.startsWith('Failed query'),
    described.slice(0, 60),
  );
  check(
    'it names the underlying cause, not an empty AggregateError',
    /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|timeout/i.test(described),
    described,
  );

  await dead.end().catch(() => {});
  await pool.end().catch(() => {});

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
