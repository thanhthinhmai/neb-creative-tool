/**
 * Flow jobs that stop answering. A call into Chrome (page.evaluate) has no limit of
 * its own: on 2026-12-27 one never came back, the job sat "running" for over half an
 * hour, holding its place, and a stop by the user could not reach it either.
 *
 * So every step has a limit (withinLimit), and the whole job has one behind it
 * (untilGivenUp). Giving up drops the job's own connection to Chrome: the call that
 * hung then fails, and the old job cannot wake up later and start a paid clip.
 */

/** Said by every failure whose clip may be made and charged all the same: not tried again by itself (autoFix.ts). */
const LOOK_FIRST = 'look in the Flow window before making it again.';
export const MAYBE_CHARGED = /look in the Flow window before making it again/;

/** `paid`: the paid call had gone out, so the clip may be made and charged — never sent again by itself. */
export class FlowStuck extends Error {
  constructor(
    readonly what: string,
    readonly ms: number,
    readonly paid: boolean,
  ) {
    super(
      `Flow: no answer for ${ms >= 120_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)}s`} (${what}). ` +
        (paid
          ? `The request may already have reached Flow and been charged: ${LOOK_FIRST}`
          : 'Nothing had been sent to be made, so no credits were spent.'),
    );
    this.name = 'FlowStuck';
  }
}

const starts = new WeakMap<object, number>();
/** A call that starts (and charges) something is about to go out on this page. */
export const noteStart = (page: object): void => void starts.set(page, startsOn(page) + 1);
/** How many such calls this page has sent. */
export const startsOn = (page: object): number => starts.get(page) ?? 0;

/**
 * A job's failure, told apart by what the job had sent: a free call that hung after the paid
 * one (the finished clip being fetched) is no reason to make the clip again.
 */
export const afterStart = (err: unknown, page: object, before: number): unknown =>
  err instanceof FlowStuck && !err.paid && startsOn(page) > before ? new FlowStuck(err.what, err.ms, true) : err;

/** `work`, or FlowStuck once `ms` have passed. */
export function withinLimit<T>(work: Promise<T>, ms: number, what: string, paid = false): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  // Its late failure (the connection dropped) has nobody left to read it.
  work.catch(() => undefined);
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new FlowStuck(what, ms, paid)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The job's page once it is open; closed again when the job was given up while it opened (Chrome can take longer to start than a stop waits). */
export async function openUnlessOver<T extends { detach: () => Promise<void> }>(opening: Promise<T>, over: () => boolean): Promise<T> {
  const opened = await opening;
  if (!over()) return opened;
  await opened.detach();
  throw new Error('Cancelled by user');
}

/**
 * A whole job: given up after `ms`, or `graceMs` after the user's stop when the job has not
 * ended by itself. `drop` cuts its connection to Chrome.
 */
export async function untilGivenUp<T>(
  work: Promise<T>,
  o: { ms: number; signal?: AbortSignal; graceMs?: number; drop: () => Promise<void> },
): Promise<T> {
  work.catch(() => undefined);
  const timers: ReturnType<typeof setTimeout>[] = [];
  let onStop: (() => void) | undefined;
  const givenUp = new Promise<never>((_, reject) => {
    timers.push(setTimeout(() => reject(new FlowStuck('the whole job', o.ms, true)), o.ms));
    onStop = () => timers.push(setTimeout(() => reject(new Error('Cancelled by user')), o.graceMs ?? 10_000));
    if (o.signal?.aborted) onStop();
    else o.signal?.addEventListener('abort', onStop, { once: true });
  });
  let ended = false;
  const done = () => {
    ended = true;
  };
  void work.then(done, done);
  try {
    return await Promise.race([work, givenUp]);
  } catch (err) {
    if (!ended) await Promise.race([o.drop().catch(() => undefined), new Promise((r) => timers.push(setTimeout(r, 5000)))]);
    throw err;
  } finally {
    timers.forEach(clearTimeout);
    if (onStop) o.signal?.removeEventListener('abort', onStop);
  }
}
