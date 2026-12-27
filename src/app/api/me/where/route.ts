import { z } from "zod";
import { AppError } from "@/core/errors";
import { cityAt } from "@/core/geo";
import { readBody, requireUser, route } from "@/core/http";
import { rateLimit } from "@/core/limits";
import { addressAt } from "@/core/where";

const input = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

/** The address at a point, for the user to check and complete. Saves nothing. */
export const POST = route(async (req) => {
  await requireUser(req);
  await rateLimit(req, "where", 10);
  const point = await readBody(req, input), city = cityAt(point);
  if (!city) throw new AppError("INVALID_INPUT", "Twiggy doesn't deliver there yet.");
  return { address: await addressAt(point, city) };
});
