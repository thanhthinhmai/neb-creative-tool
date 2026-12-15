import Anthropic from '@anthropic-ai/sdk';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db';
import { documents, runs, brands } from '../db/schema';
import * as credits from '../db/credits';
import { providers } from '../providers';
import { estimateRegen } from '../domain/pricing';
import { currentPriceSheet } from '../domain/priceSheet';
import { GEN_LENGTHS, type GenLength } from '../domain/types';
import { visibleRunSql } from '../channels/access';
import type { Viewer } from '../channels/rules';

/**
 * Flo's tools.
 *
 * The whole point of this set is grounding. A copy agent with no tools invents
 * mechanisms, invents studies, and invents proof — which for a supplement brand
 * is not a style problem but a legal one. So Flo can read the brand brief, the
 * documents it has written before, and the actual scripts of past runs; and the
 * skill prompts all instruct it to do so before writing.
 *
 * Nothing here can touch a run. Flo writes documents and can generate a
 * standalone image or clip; it cannot start, edit or spend a Script → Ads run.
 *
 * Videos follow who may see them, as in the Videos library
 * (lib/channels/access.ts): a tool that lists or reads runs, their shots or
 * their projects lists only what ctx.viewer may see, and answers a hidden id
 * as if it did not exist. Today that is scan_project_files (documents,
 * brand voice and the generators touch no video).
 */

export interface ToolContext {
  brandId: string;
  brandName: string;
  conversationId: string;
  /**
   * The signed-in person this turn acts for (the chat route's currentUser()):
   * tools that list or read videos show only what they may see. null / left
   * out = the owner's view (no sign-in yet, or an internal agent such as QC).
   */
  viewer?: Viewer;
  /** The skill this turn runs, recorded on the documents it saves. */
  skill?: string | null;
  /** Set when the user pressed Stop: paid tools refuse to start after it. */
  signal?: AbortSignal;
  /** Emitted as the activity chips shown above the reply. */
  onActivity: (label: string, detail?: string) => void;
}

export interface ToolSpec {
  definition: Anthropic.Tool;
  /** Chip text shown while it runs. */
  label: (input: Record<string, unknown>, ctx: ToolContext) => string;
  run: (input: Record<string, unknown>, ctx: ToolContext) => Promise<string>;
}

const MAX_SNIPPET = 400;

/** Paid tools check this first: nothing is charged or generated once the user pressed Stop. */
function stopIfAborted(ctx: ToolContext) {
  if (ctx.signal?.aborted) throw new Error('Stopped by the user before this ran — nothing was charged.');
}

/**
 * Charge, run, and give the charge back when the vendor call fails: a failed
 * generation must not cost the brand anything.
 */
async function charged<T>(ctx: ToolContext, amount: number, reason: string, work: () => Promise<T>): Promise<T> {
  stopIfAborted(ctx);
  await credits.spend({ brandId: ctx.brandId, amount, reason });
  try {
    return await work();
  } catch (err) {
    await credits.grant({ brandId: ctx.brandId, amount, reason: `refund: ${reason} failed` }).catch(() => {});
    throw err;
  }
}

function snippet(body: string, n = MAX_SNIPPET): string {
  const clean = body.replace(/\s+/g, ' ').trim();
  return clean.length > n ? `${clean.slice(0, n)}…` : clean;
}

export const FLO_TOOLS: Record<string, ToolSpec> = {
  read_brand_voice: {
    definition: {
      name: 'read_brand_voice',
      description:
        'Read the canonical Brand Brief for the active brand: product, mechanism, proof, ' +
        'customer, voice, and the claims that must never be made. Call this FIRST before ' +
        'writing anything. If it returns nothing, say so rather than inventing the brand.',
      input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    },
    label: (_i, ctx) => `Reading ${ctx.brandName}'s brand voice…`,
    run: async (_input, ctx) => {
      const [brief] = await db
        .select()
        .from(documents)
        .where(and(eq(documents.brandId, ctx.brandId), eq(documents.kind, 'brand_brief')))
        .orderBy(desc(documents.updatedAt))
        .limit(1);

      if (!brief) {
        return (
          'NO BRAND BRIEF SAVED. Do not invent the brand. Say plainly that the brand brief ' +
          'is missing, offer to build one with the /brand skill, and if the user wants you to ' +
          'continue anyway, mark every brand-specific claim as an assumption.'
        );
      }
      return `# ${brief.title}\n(updated ${brief.updatedAt.toISOString().slice(0, 10)})\n\n${brief.body}`;
    },
  },

  scan_documents: {
    definition: {
      name: 'scan_documents',
      description:
        'List the documents saved for this brand — briefs, research, angles, past scripts. ' +
        'Returns ids, titles and snippets. Use read_document to open one.',
      input_schema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['brand_brief', 'document', 'research', 'image', 'video'],
            description: 'Optional filter.',
          },
        },
        required: [],
        additionalProperties: false,
      },
    },
    label: () => 'Scanning documents…',
    run: async (input, ctx) => {
      const kind = input.kind as typeof documents.$inferSelect.kind | undefined;
      const rows = await db
        .select()
        .from(documents)
        .where(
          kind
            ? and(eq(documents.brandId, ctx.brandId), eq(documents.kind, kind))
            : eq(documents.brandId, ctx.brandId),
        )
        .orderBy(desc(documents.updatedAt))
        .limit(40);

      if (rows.length === 0) return 'No documents saved for this brand yet.';
      return rows
        .map(
          (d) =>
            `- id=${d.id} · ${d.kind} · "${d.title}"${d.skill ? ` · from ${d.skill}` : ''}\n  ${snippet(d.body, 200)}`,
        )
        .join('\n');
    },
  },

  read_document: {
    definition: {
      name: 'read_document',
      description: 'Read one saved document in full by its id.',
      input_schema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Document id from scan_documents.' } },
        required: ['id'],
        additionalProperties: false,
      },
    },
    label: () => 'Reading a document…',
    run: async (input, ctx) => {
      const [doc] = await db
        .select()
        .from(documents)
        .where(and(eq(documents.id, String(input.id)), eq(documents.brandId, ctx.brandId)));
      if (!doc) return 'No document with that id for this brand.';
      return `# ${doc.title}\n\n${doc.body}`;
    },
  },

  scan_project_files: {
    definition: {
      name: 'scan_project_files',
      description:
        'List the Script → Ads runs for this brand: the scripts that were actually produced, ' +
        'their styles, briefs and outcomes. The best source of the brand real voice, because ' +
        'these shipped. Lists only the runs the signed-in person may see.',
      input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    },
    label: () => 'Scanning Project files…',
    run: async (_input, ctx) => {
      // A member sees only their videos and those tagged to a channel they manage (as /videos).
      const rows = await db
        .select()
        .from(runs)
        .where(and(eq(runs.brandId, ctx.brandId), visibleRunSql(ctx.viewer ?? null, 'runs')))
        .orderBy(desc(runs.createdAt))
        .limit(15);

      if (rows.length === 0) return 'No runs produced for this brand yet.';
      return rows
        .map(
          (r) =>
            `- "${r.name}" · ${r.status} · ${r.aspectRatio} · style ${r.characterStyleId}` +
            `${r.audioSeconds ? ` · ${r.audioSeconds.toFixed(0)}s` : ''}\n` +
            `  brief: ${r.brief ? snippet(r.brief, 150) : '(none)'}\n` +
            `  script: ${snippet(r.script, 500)}`,
        )
        .join('\n\n');
    },
  },

  save_document: {
    definition: {
      name: 'save_document',
      description:
        'Save your output as a markdown document on this conversation and the brand project. ' +
        'Call this once, at the end, with the complete piece. The user edits documents — ' +
        'this is the deliverable, not the chat text.',
      input_schema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short, specific. Not "Document".' },
          body: { type: 'string', description: 'The complete piece, in markdown.' },
          kind: {
            type: 'string',
            enum: ['brand_brief', 'document', 'research'],
            description: 'brand_brief only for the canonical Brand Brief.',
          },
        },
        required: ['title', 'body', 'kind'],
        additionalProperties: false,
      },
    },
    label: (i) => `Saving "${String(i.title ?? 'document').slice(0, 40)}"…`,
    run: async (input, ctx) => {
      const kind = String(input.kind) as 'brand_brief' | 'document' | 'research';
      const [saved] = await db
        .insert(documents)
        .values({
          brandId: ctx.brandId,
          conversationId: ctx.conversationId,
          kind,
          title: String(input.title).slice(0, 200),
          body: String(input.body),
          skill: ctx.skill ?? null,
        })
        .returning({ id: documents.id });
      return `Saved as document ${saved.id}. Tell the user it is saved and summarise it in two or three lines — do not repeat the whole document in the chat.`;
    },
  },

  generate_image: {
    definition: {
      name: 'generate_image',
      description:
        'Generate one image and save it as an artifact. Costs credits, so only call it when ' +
        'the user asked for an image.',
      input_schema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Subject and composition. No style words unless the user asked for a look.' },
          aspect_ratio: { type: 'string', enum: ['9:16', '1:1', '16:9'] },
          title: { type: 'string' },
        },
        required: ['prompt', 'aspect_ratio', 'title'],
        additionalProperties: false,
      },
    },
    label: () => 'Generating an image…',
    run: async (input, ctx) => {
      const prices = currentPriceSheet();
      const imageCost = Math.round(prices.imageUsd * prices.markup * 1000) / 1000;
      const { imageUrl } = await charged(ctx, imageCost, 'copywriter: image', () =>
        providers().image.generate({
          prompt: String(input.prompt),
          aspectRatio: String(input.aspect_ratio),
        }),
      );
      const [saved] = await db
        .insert(documents)
        .values({
          brandId: ctx.brandId,
          conversationId: ctx.conversationId,
          kind: 'image',
          title: String(input.title).slice(0, 200),
          body: String(input.prompt),
          mediaUrl: imageUrl,
        })
        .returning({ id: documents.id });
      return `Image generated and saved as artifact ${saved.id} (${imageCost} credits). URL: ${imageUrl}`;
    },
  },

  generate_video: {
    definition: {
      name: 'generate_video',
      description:
        'Generate a short clip from a prompt, and save it as an artifact. Costs real credits ' +
        'per second, so confirm the length with the user before calling it unless they were ' +
        'explicit.',
      input_schema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'What is in the shot.' },
          motion: { type: 'string', description: 'One subject action plus one camera move. Keep it small.' },
          length_s: { type: 'integer', enum: [3, 5, 8] },
          aspect_ratio: { type: 'string', enum: ['9:16', '1:1', '16:9'] },
          title: { type: 'string' },
        },
        required: ['prompt', 'motion', 'length_s', 'aspect_ratio', 'title'],
        additionalProperties: false,
      },
    },
    label: () => 'Generating a video take…',
    run: async (input, ctx) => {
      const lengthS = Number(input.length_s) as GenLength;
      if (!GEN_LENGTHS.includes(lengthS)) return `length_s must be one of ${GEN_LENGTHS.join(', ')}.`;

      // A frame, then the clip animated from it — the same work as a
      // frame + video re-roll, priced from the same sheet.
      const cost = estimateRegen('frame_and_video', lengthS, currentPriceSheet());
      const clip = await charged(ctx, cost, 'copywriter: video', async () => {
        const p = providers();
        const frame = await p.image.generate({
          prompt: String(input.prompt),
          aspectRatio: String(input.aspect_ratio),
        });
        stopIfAborted(ctx);
        return p.video.generate({
          startFrameUrl: frame.imageUrl,
          prompt: String(input.motion),
          lengthS,
          aspectRatio: String(input.aspect_ratio),
        });
      });
      const [saved] = await db
        .insert(documents)
        .values({
          brandId: ctx.brandId,
          conversationId: ctx.conversationId,
          kind: 'video',
          title: String(input.title).slice(0, 200),
          body: `${input.prompt}\n\nMotion: ${input.motion}`,
          mediaUrl: clip.videoUrl,
        })
        .returning({ id: documents.id });
      return `Clip generated (${clip.durationS}s) and saved as artifact ${saved.id} (${cost} credits). URL: ${clip.videoUrl}`;
    },
  },
};

export const TOOL_DEFINITIONS: Anthropic.Tool[] = Object.values(FLO_TOOLS).map((t) => t.definition);

export async function brandContext(brandId: string): Promise<{ id: string; name: string } | null> {
  const [brand] = await db.select().from(brands).where(eq(brands.id, brandId));
  return brand ? { id: brand.id, name: brand.name } : null;
}
