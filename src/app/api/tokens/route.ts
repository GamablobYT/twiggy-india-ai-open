import { issueToken, listTokens } from "@/core/accounts";
import { rateLimit, requireSession, route } from "@/core/http";

export const GET = route(async () => ({ tokens: await listTokens((await requireSession()).user) }));

/** A bearer token for the signed-in user's own MCP client. It is shown once. */
export const POST = route(async (req) => {
  rateLimit(req, "auth", 10);
  const { token, expiresAt } = await issueToken((await requireSession()).user.id, "mcp");
  return { token, expires_at: expiresAt.toISOString() };
});
