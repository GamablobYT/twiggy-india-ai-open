import { createEvalUser, profileView } from "@/core/accounts";
import { rateLimit, readBody, route } from "@/core/http";
import { profileInput } from "@/core/schemas";

/** Open by design: the brief's automated tests call it. It only ever creates a new, empty user. */
export const POST = route(async (req) => {
  rateLimit(req, "eval", 240);
  const { user, token, expiresAt } = await createEvalUser(await readBody(req, profileInput));
  return { token, expires_at: expiresAt.toISOString(), profile: profileView(user) };
});
