import { login, profileView } from "@/core/accounts";
import { readBody, route, startSession } from "@/core/http";
import { rateLimit, sharedLimit } from "@/core/limits";
import { loginInput } from "@/core/schemas";

export const POST = route(async (req) => {
  await rateLimit(req, "auth", 10);
  const input = await readBody(req, loginInput);
  await sharedLimit(`login:${input.email}`, 10); // guesses at one account from many addresses
  const user = await login(input);
  await startSession(user);
  return profileView(user);
});
