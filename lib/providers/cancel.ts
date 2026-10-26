import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Cancelling work that is already at a vendor.
 *
 * A run or an editor job is given an AbortSignal that fires when the user
 * stops it (the worker polls its status). Every vendor call made inside it
 * reads that signal from here — no parameter threaded through each call —
 * and:
 *   - stops waiting: fal is told to cancel its queued request (not billed if
 *     it had not started), polling for Grok stops, an OpenAI request is aborted;
 *   - drops a result that arrives after the stop, instead of saving it over
 *     the shot the user had given up on.
 *
 * A request already running at the vendor may still be billed — an HTTP call
 * cannot be taken back — but nothing more is spent on it.
 */

export class Cancelled extends Error {
  constructor() {
    super('Cancelled by user');
    this.name = 'Cancelled';
  }
}

const scope = new AsyncLocalStorage<AbortSignal>();

/** Run `work` with `signal` as the cancel signal of every vendor call inside it. */
export function runCancellable<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return scope.run(signal, work);
}

export function activeSignal(): AbortSignal | undefined {
  return scope.getStore();
}

export function throwIfCancelled(): void {
  if (scope.getStore()?.aborted) throw new Cancelled();
}

export function isCancelled(err: unknown): boolean {
  return err instanceof Cancelled || (err instanceof Error && err.name === 'Cancelled');
}

/** A fetch timeout that also ends when the work is cancelled. */
export function requestSignal(timeoutMs: number): AbortSignal {
  const active = scope.getStore();
  const timeout = AbortSignal.timeout(timeoutMs);
  return active ? AbortSignal.any([timeout, active]) : timeout;
}

/** After a failed request: was it the user's stop, rather than the vendor? */
export function rethrowIfCancelled(err: unknown): never {
  if (scope.getStore()?.aborted) throw new Cancelled();
  throw err;
}

/**
 * A signal that fires once `stopped()` says so, checked every `everyMs`.
 * Call `stop()` when the work is over.
 */
export function watchForStop(stopped: () => Promise<boolean>, everyMs = 2000): { signal: AbortSignal; stop: () => void } {
  const controller = new AbortController();
  const timer = setInterval(() => {
    stopped()
      .then((yes) => {
        if (yes) {
          controller.abort();
          clearInterval(timer);
        }
      })
      .catch(() => {});
  }, everyMs);
  return { signal: controller.signal, stop: () => clearInterval(timer) };
}
