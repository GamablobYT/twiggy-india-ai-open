import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { userForToken } from "@/core/accounts";
import { AppError } from "@/core/errors";
import { bearerToken, retryAfter } from "@/core/http";
import { addressOf, PER_ADDRESS, PER_USER, quickLimit } from "@/core/limits";
import { createMcpServer } from "./server";

// Browser-based MCP clients need CORS. Only bearer tokens are accepted here,
// never cookies, so another site cannot act as a signed-in user.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Retry-After",
};

function rpcError(status: number, message: string, headers: Record<string, string> = {}) {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message } }, { status, headers: { ...CORS, ...headers } });
}

export async function POST(req: Request) {
  try {
    return await answer(req);
  } catch (e) {
    if (e instanceof AppError) return rpcError(e.status, e.message, retryAfter(e));
    throw e;
  }
}

async function answer(req: Request) {
  const address = addressOf(req); // none when Genie calls this from inside the server
  if (address) quickLimit(`address:${address}`, PER_ADDRESS);
  const token = bearerToken(req);
  const user = token && (await userForToken(token));
  if (!user) return rpcError(401, "Send a valid bearer token.", { "WWW-Authenticate": 'Bearer realm="twiggy"' });

  quickLimit(`user:${user.id}`, PER_USER);

  // Stateless: every request stands alone, so any server instance can answer it.
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await createMcpServer(user).connect(transport);
  const res = await transport.handleRequest(req);
  for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
  return res;
}

export const GET = () => rpcError(405, "This server does not open streams. Use POST.", { Allow: "POST" });
export const DELETE = () => rpcError(405, "This server keeps no sessions.", { Allow: "POST" });
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
