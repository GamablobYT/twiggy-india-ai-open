import { issueToken, listTokens } from "@/core/accounts";
import { requireSession, route } from "@/core/http";
import { rateLimit } from "@/core/limits";

export const GET = route(async () => ({ tokens: await listTokens((await requireSession()).user) }));

/** A bearer token for the signed-in user's own MCP client. It is shown once. */
export const POST = route(async (req) => {
  await rateLimit(req, "auth", 10);
  const { token, expiresAt } = await issueToken((await requireSession()).user.id, "mcp");
  return { token, expires_at: expiresAt.toISOString() };
});
