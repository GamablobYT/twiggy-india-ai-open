import { changePassword } from "@/core/accounts";
import { rateLimit, readBody, requireSession, route } from "@/core/http";
import { passwordInput } from "@/core/schemas";

export const POST = route(async (req) => {
  rateLimit(req, "auth", 10);
  const { user, token } = await requireSession();
  await changePassword(user, await readBody(req, passwordInput), token);
  return { ok: true };
});
