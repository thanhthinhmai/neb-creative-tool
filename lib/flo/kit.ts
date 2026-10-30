import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { ToolContext } from './tools';

/**
 * Another agent on Flo's engine: its own system prompt and tools, the same
 * loop (lib/flo/agent.ts on the API key, lib/flo/plan.ts on the Claude plan),
 * the same streaming, activity chips, stop and account rotation.
 *
 * A kit's tools are written once, with zod shapes: the API path gets their JSON
 * schema from the shape, the plan path registers the shape with the Agent SDK.
 * A tool can hand back pictures as well as words, so the model can look at
 * what it is working on (the video editor shows it its shots).
 */

export interface ToolImage {
  mediaType: 'image/jpeg' | 'image/png';
  /** Base64, no data: prefix. */
  data: string;
}

export interface ToolOutput {
  text: string;
  images?: ToolImage[];
}

export interface KitTool {
  description: string;
  shape: Record<string, z.ZodType>;
  /** Chip text shown while it runs. */
  label: (input: Record<string, unknown>) => string;
  run: (input: Record<string, unknown>, ctx: ToolContext) => Promise<string | ToolOutput>;
}

export interface AgentKit {
  /** The MCP server name on the plan path (letters only). */
  server: string;
  /** What the UI calls it, for messages ("The video editor declined…"). */
  noun: string;
  system: string;
  tools: Record<string, KitTool>;
  maxIterations?: number;
}

export const asOutput = (r: string | ToolOutput): ToolOutput => (typeof r === 'string' ? { text: r } : r);

/** The kit's tools as the Messages API takes them. */
export function kitDefinitions(kit: AgentKit): Anthropic.Tool[] {
  return Object.entries(kit.tools).map(([name, t]) => {
    const schema = z.toJSONSchema(z.object(t.shape)) as Record<string, unknown>;
    delete schema.$schema;
    return { name, description: t.description, input_schema: schema as Anthropic.Tool['input_schema'] };
  });
}

/** A tool's answer as a tool_result block's content (API path). */
export function toResultContent(out: ToolOutput): Anthropic.ToolResultBlockParam['content'] {
  if (!out.images?.length) return out.text;
  return [
    { type: 'text', text: out.text },
    ...out.images.map((im) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: im.mediaType, data: im.data } })),
  ];
}

/** A tool's answer as MCP content (plan path). */
export function toMcpContent(out: ToolOutput) {
  return [
    { type: 'text' as const, text: out.text },
    ...(out.images ?? []).map((im) => ({ type: 'image' as const, data: im.data, mimeType: im.mediaType })),
  ];
}
