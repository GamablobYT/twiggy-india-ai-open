import { profileView, signup } from "@/core/accounts";
import { readBody, route, startSession } from "@/core/http";
import { rateLimit } from "@/core/limits";
import { signupInput } from "@/core/schemas";

export const POST = route(async (req) => {
  await rateLimit(req, "auth", 10);
  const user = await signup(await readBody(req, signupInput));
  await startSession(user);
  return profileView(user);
});
