import { createGuest, profileView } from "@/core/accounts";
import { readBody, route, startSession } from "@/core/http";
import { rateLimit } from "@/core/limits";
import { profileInput } from "@/core/schemas";

/** A throwaway account, so anyone can try Genie without an email address. */
export const POST = route(async (req) => {
  await rateLimit(req, "auth", 10);
  const user = await createGuest(await readBody(req, profileInput));
  await startSession(user);
  return profileView(user);
});
