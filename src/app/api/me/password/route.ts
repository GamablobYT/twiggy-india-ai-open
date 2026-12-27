import { changePassword } from "@/core/accounts";
import { readBody, requireSession, route } from "@/core/http";
import { rateLimit } from "@/core/limits";
import { passwordInput } from "@/core/schemas";

export const POST = route(async (req) => {
  await rateLimit(req, "auth", 10);
  const { user, token } = await requireSession();
  await changePassword(user, await readBody(req, passwordInput), token);
  return { ok: true };
});
