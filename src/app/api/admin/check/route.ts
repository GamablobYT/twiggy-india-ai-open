import { requireAdmin } from "@/core/admin";
import { rateLimit, route } from "@/core/http";
import { getSettings } from "@/core/settings";
import { checkSpeech } from "@/core/speech";

export const maxDuration = 60;

/** Tries the voice keys. Costs a fraction of a rupee. */
export const POST = route(async (req) => {
  await requireAdmin();
  rateLimit(req, "check", 6);
  return { checks: await checkSpeech(await getSettings()) };
});
