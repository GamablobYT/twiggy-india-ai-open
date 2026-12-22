import { revokeToken } from "@/core/accounts";
import { endSession, route, sessionToken } from "@/core/http";

export const POST = route(async () => {
  const token = await sessionToken();
  if (token) await revokeToken(token);
  await endSession();
  return { ok: true };
});
