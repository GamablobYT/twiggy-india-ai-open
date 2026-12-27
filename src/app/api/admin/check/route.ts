import { requireAdmin } from "@/core/admin";
import { route } from "@/core/http";
import { rateLimit } from "@/core/limits";
import { getSettings, settingsView } from "@/core/settings";
import { checkSpeech } from "@/core/speech-check";

export const maxDuration = 60;

/** Tries the voice keys, and notes whose credits ran out or came back. Costs a few rupees at most. */
export const POST = route(async (req) => {
  await requireAdmin();
  await rateLimit(req, "check", 6);
  const checks = await checkSpeech(await getSettings());
  return { checks, view: await settingsView() };
});
