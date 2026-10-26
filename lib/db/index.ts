import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const rawUrl = process.env.DATABASE_URL ?? "postgres://creative:creative@localhost:5433/creative";

/**
 * "localhost" is not a safe host string here, and the failure it causes is ugly
 * enough to be worth this much explanation.
 *
 * On Windows `localhost` resolves to TWO addresses — ::1 and 127.0.0.1 — so
 * Node opens both in parallel (happy eyeballs, on by default since Node 20).
 * When Postgres is down BOTH are refused, and Node then builds the combined
 * `AggregateError` with a null error list. Constructing it throws
 *
 *     TypeError: object null is not iterable (Symbol(Symbol.iterator))
 *
 * from inside an internal socket callback — a different tick from the awaited
 * query. So the query promise NEVER SETTLES. Nothing rejects, `try/catch` never
 * runs, `connectionTimeoutMillis` never gets a chance, and the Server Component
 * awaiting it hangs until the request is abandoned, while the process takes an
 * uncaughtException. /vsl hung for 60s+ and showed a crash overlay instead of
 * the "Database not reachable" banner sitting ready ten lines below.
 *
 * Pinning to one address family removes the parallel-connect path entirely, so
 * a refused connection is an ordinary rejection again. 127.0.0.1 is also the
 * correct target regardless: docker publishes 5433 on IPv4.
 *
 * Only the exact host `localhost` is rewritten — a real hostname is left alone.
 */
export function pinToIpv4Loopback(connectionString: string): string {
  try {
    const u = new URL(connectionString);
    if (u.hostname === "localhost") {
      u.hostname = "127.0.0.1";
      return u.toString();
    }
  } catch {
    // Not URL-shaped (e.g. a libpq key=value string). Leave it untouched.
  }
  return connectionString;
}

const url = pinToIpv4Loopback(rawUrl);

declare global {
  var __creativePool: Pool | undefined;
}

/**
 * The timeouts below are not tuning. Without them a query can never settle, and
 * a promise that never settles cannot be caught.
 *
 * When Postgres goes away, the pool keeps handing out sockets that are already
 * dead. `pool.query()` then waits forever, so a Server Component awaiting it
 * never renders and the request hangs until the browser gives up — while the
 * `try/catch` wrapped around that query sits there as dead code. That is how a
 * stopped database turned /vsl into an infinite hang instead of the "Database
 * not reachable" banner the page already had written and ready to show.
 *
 * Every one of these is a deadline that forces the promise to REJECT, which is
 * what turns an invisible hang into an error someone can actually handle.
 */
const pool =
  globalThis.__creativePool ??
  new Pool({
    connectionString: url,
    max: 10,
    // Do not queue behind a server that is not listening.
    connectionTimeoutMillis: 5_000,
    // Evict sockets that died while idle: server restart, container stop, sleep.
    idleTimeoutMillis: 30_000,
    keepAlive: true,
    // Last line of defence — a connected server that stops answering.
    query_timeout: 20_000,
  });

/**
 * Required by pg, not optional.
 *
 * An error on an IDLE client is emitted on the pool itself. EventEmitter
 * rethrows an 'error' event that has no listener as an uncaught exception, so
 * one dead idle connection takes down the whole process — which is what kills
 * the worker mid-run, after the job it was working on already succeeded.
 */
if (pool.listenerCount("error") === 0) {
  pool.on("error", (err) => {
    console.error(`[db] idle client error (pool stays up): ${err.message}`);
  });
}

if (process.env.NODE_ENV !== "production") globalThis.__creativePool = pool;

/**
 * Say what actually went wrong.
 *
 * Drizzle wraps a failure in a DrizzleQueryError whose `.message` is the entire
 * SQL statement, and the AggregateError underneath it — Node tried IPv4 and
 * IPv6 and both refused — carries an EMPTY message. Reporting either one tells
 * the reader nothing, so walk the cause chain to the first thing that names a
 * real cause, e.g. "ECONNREFUSED 127.0.0.1:5433".
 */
/**
 * Whatever this function returns is rendered in the browser, so it is a
 * credential sink. pg and libpq both quote the conninfo they were handed in
 * some error messages, and DATABASE_URL carries a password — so every string
 * leaving describeDbError goes through here first. Covered by verify:secrets,
 * which caught this leaking a password onto the /vsl banner.
 */
function redactCredentials(text: string): string {
  return text
    // scheme://user:password@host -> scheme://<redacted>@host
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1<redacted>@")
    // libpq key=value form
    .replace(/\bpassword\s*=\s*\S+/gi, "password=<redacted>");
}

export function describeDbError(err: unknown): string {
  const found: string[] = [];

  const visit = (e: unknown, depth: number) => {
    if (!e || depth > 4 || found.length >= 4) return;
    const any = e as { code?: unknown; address?: unknown; port?: unknown; message?: unknown; errors?: unknown; cause?: unknown };

    if (typeof any.code === "string") {
      found.push(
        any.address && any.port ? `${any.code} ${any.address}:${any.port}` : any.code,
      );
    } else if (typeof any.message === "string" && any.message && !any.message.startsWith("Failed query")) {
      found.push(any.message.split("\n")[0]);
    }

    for (const inner of Array.isArray(any.errors) ? any.errors : []) visit(inner, depth + 1);
    visit(any.cause, depth + 1);
  };

  visit(err, 0);

  const unique = [...new Set(found)];
  const reason = unique.length
    ? unique.slice(0, 2).join(" · ")
    : err instanceof Error
      ? err.message.split("\n")[0]
      : String(err);

  return redactCredentials(reason);
}

export const db = drizzle(pool, { schema });
export { schema, pool };
