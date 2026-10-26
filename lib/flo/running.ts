/**
 * The AI Copywriter turns running in this process, by conversation, so Stop can
 * reach them. Dropping the browser's request is not enough on its own: the dev
 * server does not always tell the route, and the model kept writing (and paid
 * tools kept going) after the user pressed Stop. The page therefore also calls
 * POST /api/flo/chat/stop, which aborts the turn here.
 */
const running = new Map<string, AbortController>();

export function startTurn(conversationId: string): AbortController {
  running.get(conversationId)?.abort();
  const c = new AbortController();
  running.set(conversationId, c);
  return c;
}

export function endTurn(conversationId: string, c: AbortController): void {
  if (running.get(conversationId) === c) running.delete(conversationId);
}

/** Stop the conversation's running turn; false when none runs here. */
export function stopTurn(conversationId: string): boolean {
  const c = running.get(conversationId);
  if (!c) return false;
  c.abort();
  return true;
}
