import { claimAccount, profileView } from "@/core/accounts";
import { rateLimit, readBody, requireSession, route } from "@/core/http";
import { claimInput } from "@/core/schemas";

/** Turns a guest into an account that can log in again. */
export const POST = route(async (req) => {
  rateLimit(req, "auth", 10);
  return profileView(await claimAccount((await requireSession()).user, await readBody(req, claimInput)));
});
