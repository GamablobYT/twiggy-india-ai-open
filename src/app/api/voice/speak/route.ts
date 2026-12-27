import { z } from "zod";
import { AppError } from "@/core/errors";
import { readBody, requireUser, route } from "@/core/http";
import { DAY, rateLimit } from "@/core/limits";
import { getSettings } from "@/core/settings";
import { MAX_SPOKEN, speak } from "@/core/speech";
import { voicePlan } from "@/core/voice-plan";

export const maxDuration = 30;
const input = z.object({ text: z.string().trim().min(1).max(MAX_SPOKEN) });

/** Reads one sentence aloud. If this fails, the page uses the browser's own voice. */
export const POST = route(async (req) => {
  await requireUser(req);
  await rateLimit(req, "speak", 60);
  await rateLimit(req, "speak", 600, DAY);
  const { text } = await readBody(req, input);
  const settings = await getSettings();
  const audio = await speak(text, settings, (await voicePlan(settings)).talk);
  if (!audio) throw new AppError("VOICE_FAILED", "Use the browser's own voice.");
  return new Response(audio, { headers: { "content-type": "audio/mpeg", "cache-control": "no-store" } });
});
