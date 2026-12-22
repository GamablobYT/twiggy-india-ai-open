import { profileView, signup } from "@/core/accounts";
import { rateLimit, readBody, route, startSession } from "@/core/http";
import { signupInput } from "@/core/schemas";

export const POST = route(async (req) => {
  rateLimit(req, "auth", 10);
  const user = await signup(await readBody(req, signupInput));
  await startSession(user);
  return profileView(user);
});
