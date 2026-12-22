import { issueToken } from "@/core/accounts";
import { requireUser, route } from "@/core/http";

/** A bearer token for the signed-in user's own MCP client. It is shown once. */
export const POST = route(async (req) => {
  const { token, expiresAt } = await issueToken((await requireUser(req)).id, "mcp");
  return { token, expires_at: expiresAt.toISOString() };
});
