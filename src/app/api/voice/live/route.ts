import { upgradeWebSocket } from "@vercel/functions";
import { AppError } from "@/core/errors";
import { requireUser, route } from "@/core/http";
import { DAY, rateLimit } from "@/core/limits";
import { serveEar } from "@/core/live-speech";
import { getSettings } from "@/core/settings";
import { voicePlan } from "@/core/voice-plan";

export const maxDuration = 90;

/** Another site's page could open this with the user's cookie, because browsers let any page open a WebSocket. */
const fromOurPage = (req: Request) => URL.parse(req.headers.get("origin") ?? "")?.host === req.headers.get("host");

/** Live listening. Sound goes in and text comes out over one WebSocket, for one thing the user says. */
export const GET = route(async (req) => {
  if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") throw new AppError("INVALID_INPUT", "Open this with a WebSocket.");
  if (!fromOurPage(req)) throw new AppError("UNAUTHORIZED", "Open this from Genie's own page.");
  await requireUser(req);
  await rateLimit(req, "hear", 20);
  await rateLimit(req, "hear", 300, DAY);
  const settings = await getSettings(), { listen } = await voicePlan(settings);
  if (!listen.length) throw new AppError("VOICE_FAILED", "No speech service is available right now.");
  return upgradeWebSocket((browser) => serveEar(browser as Parameters<typeof serveEar>[0], listen, settings), { maxPayload: 32_000 });
});
