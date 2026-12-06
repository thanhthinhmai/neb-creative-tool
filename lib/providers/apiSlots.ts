import { atOnce } from '../accounts/atOnce';

/**
 * Clips at once on one API service (Grok, Google Flow API, fal), all its keys
 * together: Settings › Pacing › "Clips at once per API service" (apiClips),
 * read on every start so a change applies to the next clip. Per process: the
 * app and the worker each hold their own count.
 */

const running = new Map<string, number>();
const waiting = new Map<string, (() => void)[]>();

function release(service: string): void {
  running.set(service, Math.max(0, (running.get(service) ?? 1) - 1));
  const next = waiting.get(service)?.shift();
  if (next) next();
}

export async function withApiSlot<T>(service: string, fn: () => Promise<T>): Promise<T> {
  while ((running.get(service) ?? 0) >= atOnce('apiClips')) {
    await new Promise<void>((resolve) => {
      const list = waiting.get(service) ?? [];
      list.push(resolve);
      waiting.set(service, list);
      // The limit may have been raised on the page: look again now and then.
      setTimeout(resolve, 5000);
    });
  }
  running.set(service, (running.get(service) ?? 0) + 1);
  try {
    return await fn();
  } finally {
    release(service);
  }
}
