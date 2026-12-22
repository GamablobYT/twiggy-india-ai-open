import { login, profileView } from "@/core/accounts";
import { rateLimit, readBody, route, startSession } from "@/core/http";
import { loginInput } from "@/core/schemas";

export const POST = route(async (req) => {
  rateLimit(req, "auth", 10);
  const user = await login(await readBody(req, loginInput));
  await startSession(user);
  return profileView(user);
});
