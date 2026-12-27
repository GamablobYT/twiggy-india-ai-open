import { claimAccount, profileView } from "@/core/accounts";
import { readBody, requireSession, route } from "@/core/http";
import { rateLimit } from "@/core/limits";
import { claimInput } from "@/core/schemas";

/** Turns a guest into an account that can log in again. */
export const POST = route(async (req) => {
  await rateLimit(req, "auth", 10);
  return profileView(await claimAccount((await requireSession()).user, await readBody(req, claimInput)));
});
