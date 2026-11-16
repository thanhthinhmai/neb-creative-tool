import { asc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { chatMessages, conversations } from '@/lib/db/schema';
import { editInBrand } from '@/lib/api/guard';
import { runFlo, normaliseModel } from '@/lib/flo/agent';
import { chatModel } from '@/lib/anthropic';
import { buildHistory, buildTranscript } from '@/lib/flo/history';
import { endTurn, startTurn } from '@/lib/flo/running';
import { videoEditKit } from '@/lib/videoEdit/agent';
import { previewInBackground } from '@/lib/videoEdit/build';
import { withIdempotency } from '@/lib/api/idempotency';

export const maxDuration = 800;

/**
 * One chat turn with the video editor agent, streamed as Server-Sent Events —
 * the AI Copywriter's engine (lib/flo/agent.ts) with the video tools
 * (lib/videoEdit/agent.ts). Body: { message, model? }.
 *
 * Events: the copywriter's (text, activity, backend, done, error), then, when
 * the turn changed the edit, { type: 'building' } and { type: 'preview', url }
 * once the new preview is rendered. Stop: POST /api/flo/chat/stop with the
 * edit's conversationId, or drop the request.
 */
async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const edit = await editInBrand(id);
  if (!edit) return json({ error: 'Edit not found.' }, 404);
  if (edit.status !== 'ready' || !edit.conversationId) return json({ error: 'The video is not ready to edit yet.' }, 409);
  const brand = await currentBrand();
  if (!brand) return json({ error: 'No brand configured.' }, 400);
  const body = await req.json().catch(() => null);
  const text = String(body?.message ?? '').trim();
  if (!text) return json({ error: 'message is required' }, 400);
  const model = normaliseModel(body?.model, chatModel());
  const conversationId = edit.conversationId;

  const [userRow] = await db.insert(chatMessages).values({ conversationId, role: 'user', content: [{ type: 'text', text }] }).returning({ id: chatMessages.id });
  const stored = await db.select().from(chatMessages).where(eq(chatMessages.conversationId, conversationId)).orderBy(asc(chatMessages.createdAt));
  const history = buildHistory({ stored });
  const transcript = buildTranscript(history);

  const abort = startTurn(conversationId);
  req.signal.addEventListener('abort', () => abort.abort(), { once: true });
  const kit = videoEditKit({ editId: id, brandId: brand.id });
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let open = true;
      const send = (data: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        } catch {
          open = false;
          abort.abort();
        }
      };
      send({ type: 'turn', userMessageId: userRow.id });
      let said = '';
      const activity: { label: string }[] = [];
      let finished = false;
      try {
        for await (const event of runFlo({
          ctx: { brandId: brand.id, brandName: brand.name, conversationId },
          history,
          transcript,
          model,
          signal: abort.signal,
          kit,
        })) {
          if (event.type === 'text') said += event.delta;
          if (event.type === 'activity') activity.push({ label: event.label });
          if (event.type === 'done') {
            finished = true;
            await db.insert(chatMessages).values({ conversationId, role: 'assistant', content: [{ type: 'text', text: event.text }], activity: event.activity });
            await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));
          }
          send(event);
        }
      } catch (err) {
        send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      } finally {
        if (!finished && said.trim()) {
          await db
            .insert(chatMessages)
            .values({ conversationId, role: 'assistant', content: [{ type: 'text', text: `${said.trimEnd()}\n\n_(stopped)_` }], activity })
            .catch(() => {});
        }
        endTurn(conversationId, abort);
        // Whatever the turn changed — even a stopped one — is shown.
        if (kit.changed()) {
          send({ type: 'building' });
          try {
            // In the background: erasing can outlast this stream, and it finishes even if the page is closed.
            send({ type: 'preview', url: await previewInBackground(id) });
          } catch (err) {
            send({ type: 'error', message: `The preview could not be rendered: ${err instanceof Error ? err.message : String(err)}` });
          }
        }
        open = false;
        try {
          controller.close();
        } catch {
          /* closed by the client */
        }
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' },
  });
}

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
