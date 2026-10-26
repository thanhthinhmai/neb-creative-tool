import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { contextFor } from '@/lib/mcp/call';
import { createMcpServer } from '@/lib/mcp/server';

/**
 * MCP server (Model Context Protocol, Streamable HTTP) for AI agents: Claude
 * Code, Claude Desktop and other MCP clients use Creative-tool as tools.
 *
 *   claude mcp add --transport http creative-tool <origin>/api/mcp --header "Authorization: Bearer ct_…"
 *
 * Stateless: a fresh server and transport per POST, no session ids, JSON
 * answers. proxy.ts has already checked the API token or session; each tool
 * calls the app's own /api routes with that same Authorization header (or
 * cookie), so nothing here bypasses the API's rules. Only POST: with no
 * sessions there is no server-to-client stream to open (GET) or end
 * (DELETE), so those answer 405 (Next.js, for methods a route does not export).
 */

// A tool call can wait for a whole AI Copywriter reply (that route allows 300 s).
export const maxDuration = 300;

export async function POST(req: Request) {
  const server = createMcpServer(contextFor(req));
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    // The JSON answer is complete once handleRequest resolves.
    void transport.close().catch(() => {});
    void server.close().catch(() => {});
  }
}
