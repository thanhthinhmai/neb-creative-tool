import { asc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { conversations, chatMessages } from '@/lib/db/schema';
import { runFlo, titleFrom, normaliseModel } from '@/lib/flo/agent';
import { chatModel } from '@/lib/anthropic';
import { extractSkill, getSkill } from '@/lib/flo/skills';
import { buildHistory, buildTranscript } from '@/lib/flo/history';
import { endTurn, startTurn } from '@/lib/flo/running';
import { withIdempotency } from '@/lib/api/idempotency';
import { requestViewer } from '@/lib/api/guard';

export const maxDuration = 300;

/**
 * Streams the AI Copywriter's reply as Server-Sent Events.
 *
 * The user's raw text is what gets stored and displayed; the skill brief and
 * the create-mode instruction are appended only on the way to the model.
 *
 * Body: { message, conversationId?, skill?, createMode?, model?, retry? }.
 * `retry` answers the last message again (after a failed reply) instead of
 * storing it twice.
 *
 * Stop is real: when the browser drops the request, the model and its tools are
 * aborted (no paid tool starts after it). What was already written is kept as
 * the reply, marked stopped; a stop before any word removes the message — and
 * the conversation, when that was its only message — so nothing is left
 * half-made.
 */
async function postHandler(req: Request) {
  const body = await req.json().catch(() => null);
  const rawText = String(body?.message ?? '').trim();
  const conversationId = body?.conversationId ? String(body.conversationId) : null;
  const createMode = body?.createMode ? String(body.createMode) : null;
  const retry = Boolean(body?.retry);

  if (!rawText) return json({ error: 'message is required' }, 400);

  const brand = await currentBrand();
  if (!brand) return json({ error: 'No brand configured yet.' }, 400);
  // Who is asking (session or API token): Flo's tools show them only the videos they may see.
  const viewer = await requestViewer();

  let conversation = conversationId
    ? (await db.select().from(conversations).where(eq(conversations.id, conversationId)))[0]
    : undefined;
  if (conversation && conversation.brandId !== brand.id) return json({ error: 'not found' }, 404);

  const wantedModel = normaliseModel(body?.model, chatModel());
  const isNew = !conversation;
  if (!conversation) {
    [conversation] = await db.insert(conversations).values({ brandId: brand.id, model: wantedModel, title: titleFrom(rawText) }).returning();
  } else if (conversation.model !== wantedModel) {
    await db.update(conversations).set({ model: wantedModel }).where(eq(conversations.id, conversation.id));
  }

  // A leading slash command selects a skill; the rest is the user's own brief.
  const { skill } = extractSkill(rawText);
  const explicitSkill = body?.skill ? getSkill(String(body.skill)) : null;
  const activeSkill = skill ?? explicitSkill ?? null;

  let stored = await db.select().from(chatMessages).where(eq(chatMessages.conversationId, conversation.id)).orderBy(asc(chatMessages.createdAt));
  const lastRow = stored[stored.length - 1];
  // Retry: the last message is this user turn with no reply yet — answer it, do not store it again.
  const reuse = retry && lastRow?.role === 'user';
  let userRowId: string;
  if (reuse) {
    userRowId = lastRow.id;
  } else {
    const [row] = await db
      .insert(chatMessages)
      .values({ conversationId: conversation.id, role: 'user', content: [{ type: 'text', text: rawText }], skill: activeSkill?.id ?? null })
      .returning({ id: chatMessages.id });
    userRowId = row.id;
    stored = await db.select().from(chatMessages).where(eq(chatMessages.conversationId, conversation.id)).orderBy(asc(chatMessages.createdAt));
  }

  const history = buildHistory({ stored, createMode });
  const transcript = buildTranscript(history);

  // Aborted by Stop (POST /api/flo/chat/stop), the browser dropping the request, or the stream being cancelled.
  const abort = startTurn(conversation.id);
  req.signal.addEventListener('abort', () => abort.abort(), { once: true });

  const encoder = new TextEncoder();
  const convo = conversation;
  const stream = new ReadableStream({
    async start(controller) {
      let open = true;
      const send = (data: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        } catch {
          // The reader is gone: nobody is listening, so stop the work.
          open = false;
          abort.abort();
        }
      };
      send({ type: 'conversation', id: convo.id, title: convo.title, userMessageId: userRowId });

      let text = '';
      const activity: { label: string }[] = [];
      let finished = false;
      try {
        for await (const event of runFlo({
          ctx: { brandId: brand.id, brandName: brand.name, conversationId: convo.id, skill: activeSkill?.id ?? null, viewer },
          history,
          transcript,
          model: wantedModel,
          hint: { skill: activeSkill?.id ?? null, createMode },
          signal: abort.signal,
        })) {
          if (event.type === 'text') text += event.delta;
          if (event.type === 'activity') activity.push({ label: event.label });
          if (event.type === 'done') {
            finished = true;
            await db.insert(chatMessages).values({ conversationId: convo.id, role: 'assistant', content: [{ type: 'text', text: event.text }], activity: event.activity });
            await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, convo.id));
          }
          send(event);
        }
      } catch (err) {
        send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      } finally {
        if (!finished && abort.signal.aborted) {
          if (text.trim()) {
            // Keep what the user already read, marked as stopped.
            await db
              .insert(chatMessages)
              .values({ conversationId: convo.id, role: 'assistant', content: [{ type: 'text', text: `${text.trimEnd()}\n\n_(stopped)_` }], activity })
              .catch(() => {});
          } else {
            // Nothing was written: no half-made message or chat stays behind.
            await db.delete(chatMessages).where(eq(chatMessages.id, userRowId)).catch(() => {});
            if (isNew) await db.delete(conversations).where(eq(conversations.id, convo.id)).catch(() => {});
          }
        }
        endTurn(convo.id, abort);
        open = false;
        try {
          controller.close();
        } catch {
          /* already closed by the client */
        }
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      // Nginx and friends buffer SSE by default, which makes the whole thing arrive at once at the end.
      'x-accel-buffering': 'no',
    },
  });
}

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
