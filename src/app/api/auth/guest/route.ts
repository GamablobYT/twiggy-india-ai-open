import { createGuest, profileView } from "@/core/accounts";
import { rateLimit, readBody, route, startSession } from "@/core/http";
import { profileInput } from "@/core/schemas";

/** A throwaway account, so anyone can try Genie without an email address. */
export const POST = route(async (req) => {
  rateLimit(req, "auth", 10);
  const user = await createGuest(await readBody(req, profileInput));
  await startSession(user);
  return profileView(user);
});
