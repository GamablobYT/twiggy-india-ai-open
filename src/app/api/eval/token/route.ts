import { createEvalUser, profileView } from "@/core/accounts";
import { readBody, route } from "@/core/http";
import { addressOf, quickLimit } from "@/core/limits";
import { evalInput } from "@/core/schemas";

/** Open by design: the brief's automated tests call it. It only ever creates a new, empty user. */
export const POST = route(async (req) => {
  quickLimit(`eval:${addressOf(req)}`, 240);
  const { user, token, expiresAt } = await createEvalUser(await readBody(req, evalInput));
  return { token, expires_at: expiresAt.toISOString(), profile: profileView(user) };
});
