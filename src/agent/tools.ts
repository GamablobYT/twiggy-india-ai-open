import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type Anthropic from "@anthropic-ai/sdk";
import { issueToken, revokeToken } from "@/core/accounts";
import { GET, POST } from "@/mcp/http";
import type { ToolOutcome } from "./events";

/**
 * Genie is an ordinary MCP client: same endpoint, same bearer token, same
 * checks as Claude Desktop. Requests go straight to the /mcp handler instead
 * of over the network, which saves a round trip and needs no public URL.
 */
export async function connectTools(userId: string) {
  const { token } = await issueToken(userId, "genie");
  const client = new Client({ name: "genie", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://genie.internal/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: async (url, init) => (init?.method === "POST" ? POST(new Request(url, init)) : GET()),
  });
  const close = async () => {
    await client.close().catch(() => {});
    await revokeToken(token);
  };

  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    const definitions: Anthropic.Beta.BetaTool[] = tools.map((t) => ({
      name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
    }));
    const call = async (name: string, input: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: input });
      const text = (result.content as { text?: string }[]).map((c) => c.text ?? "").join("");
      return { text, outcome: readOutcome(text, Boolean(result.isError)) };
    };
    return { definitions, call, close };
  } catch (e) {
    await close();
    throw e;
  }
}
export type Tools = Awaited<ReturnType<typeof connectTools>>;

/** Also used on stored results, so a reloaded chat looks the same as a live one. */
export function readOutcome(text: string, isError: boolean): ToolOutcome {
  let data: unknown;
  try { data = JSON.parse(text); } catch { data = undefined; }
  if (!isError) return { ok: true, data };
  const error = (data as { error?: { code: string; message: string } } | undefined)?.error;
  const { code = "INVALID_INPUT", message = "That request was not valid.", ...details } = error ?? {};
  return { ok: false, code, message, details };
}
