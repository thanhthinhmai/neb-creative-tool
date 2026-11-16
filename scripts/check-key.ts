/**
 * Is the Anthropic key working? Run: npm run check:key
 *
 * Three escalating checks, because "the key is wrong" and "the key is fine but
 * Flo is broken" are different problems and the error messages for them look
 * alike from inside the app:
 *
 *   1. credentials resolve and a trivial request succeeds
 *   2. streaming works (Flo streams; a non-streaming success proves nothing)
 *   3. tool use works (Flo's whole value is grounding via tools)
 *
 * Costs a fraction of a cent.
 */
import Anthropic from '@anthropic-ai/sdk';

const MODEL = process.env.FLO_CHECK_MODEL ?? 'claude-opus-5-5';

function keyShape(): string {
  const k = process.env.ANTHROPIC_API_KEY;
  if (!k) return 'ANTHROPIC_API_KEY not set (may still resolve via ant profile)';
  return `${k.slice(0, 7)}…${k.slice(-4)} · ${k.length} chars`;
}

async function main() {
  console.log(`\nkey    : ${keyShape()}`);
  console.log(`model  : ${MODEL}\n`);

  const client = new Anthropic();
  let failed = 0;

  // ── 1. Auth ──────────────────────────────────────────────────────────────
  try {
    const t0 = Date.now();
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 16,
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
    });
    const text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    console.log(`PASS  auth + basic request       ${((Date.now() - t0) / 1000).toFixed(2)}s`);
    console.log(`      model returned "${text}" · in ${res.usage.input_tokens} / out ${res.usage.output_tokens} tokens`);
  } catch (err) {
    failed++;
    console.log('FAIL  auth + basic request');
    report(err);
    console.log('\nNothing else can pass while this fails.\n');
    process.exitCode = 1;
    return;
  }

  // ── 2. Streaming ─────────────────────────────────────────────────────────
  try {
    const t0 = Date.now();
    let deltas = 0;
    const stream = client.messages.stream({
      model: MODEL,
      max_tokens: 64,
      messages: [{ role: 'user', content: 'Count from one to five, words only.' }],
    });
    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') deltas++;
    }
    await stream.finalMessage();
    console.log(`PASS  streaming                  ${((Date.now() - t0) / 1000).toFixed(2)}s · ${deltas} text deltas`);
  } catch (err) {
    failed++;
    console.log('FAIL  streaming');
    report(err);
  }

  // ── 3. Tool use ──────────────────────────────────────────────────────────
  // Flo is a tool loop. A model that answers but never calls a tool would make
  // every reply ungrounded, which is the failure this whole design exists to
  // prevent — so it gets its own check.
  try {
    const t0 = Date.now();
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      tools: [
        {
          name: 'read_brand_voice',
          description: 'Read the canonical brand brief. Call this before writing anything.',
          input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
        },
      ],
      messages: [{ role: 'user', content: 'Write one headline for this brand.' }],
    });
    const calledTool = res.content.some((b) => b.type === 'tool_use');
    if (calledTool) {
      console.log(`PASS  tool use                   ${((Date.now() - t0) / 1000).toFixed(2)}s · model called read_brand_voice`);
    } else {
      failed++;
      console.log(`FAIL  tool use — model answered without calling the tool (stop_reason: ${res.stop_reason})`);
    }
  } catch (err) {
    failed++;
    console.log('FAIL  tool use');
    report(err);
  }

  console.log(
    failed === 0
      ? '\nKey works. Flo will use it — make sure FLO=mock is NOT set in .env.local.\n'
      : `\n${failed} check(s) failed.\n`,
  );
  process.exitCode = failed === 0 ? 0 : 1;
}

function report(err: unknown) {
  if (err instanceof Anthropic.AuthenticationError) {
    console.log('      The key was rejected. Check it at console.anthropic.com/settings/keys.');
  } else if (err instanceof Anthropic.PermissionDeniedError) {
    console.log('      Key is valid but not permitted for this model or workspace.');
  } else if (err instanceof Anthropic.RateLimitError) {
    console.log('      Rate limited — the key works, try again shortly.');
  } else if (err instanceof Anthropic.APIConnectionError) {
    console.log('      Could not reach the API. Network, proxy or firewall.');
  } else if (err instanceof Anthropic.NotFoundError) {
    console.log(`      Model "${MODEL}" not found for this account.`);
  }
  const e = err as { status?: number; message?: string };
  console.log(`      ${e.status ? `HTTP ${e.status} · ` : ''}${e.message ?? String(err)}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
