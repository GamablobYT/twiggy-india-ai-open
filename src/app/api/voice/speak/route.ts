import { z } from "zod";
import { AppError } from "@/core/errors";
import { rateLimit, readBody, requireUser, route } from "@/core/http";
import { getSettings, voiceModes } from "@/core/settings";
import { MAX_SPOKEN, speak } from "@/core/speech";

export const maxDuration = 30;
const input = z.object({ text: z.string().trim().min(1).max(MAX_SPOKEN) });

/** Reads one sentence aloud. If this fails, the page uses the browser's own voice. */
export const POST = route(async (req) => {
  await requireUser(req);
  rateLimit(req, "speak", 60);
  const { text } = await readBody(req, input);
  const settings = await getSettings();
  if (voiceModes(settings).output === "browser") throw new AppError("VOICE_FAILED", "Use the browser's own voice.");
  try {
    return new Response(await speak(text, settings.sarvam_voice), { headers: { "content-type": "audio/mpeg", "cache-control": "no-store" } });
  } catch (e) {
    console.error(e);
    throw new AppError("VOICE_FAILED", "Couldn't read that aloud.");
  }
});
