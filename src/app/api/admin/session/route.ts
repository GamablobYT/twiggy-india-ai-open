import { z } from "zod";
import { adminLogin, adminLogout } from "@/core/admin";
import { readBody, route } from "@/core/http";
import { rateLimit } from "@/core/limits";

const input = z.object({ password: z.string().min(1).max(200) });

export const POST = route(async (req) => {
  await rateLimit(req, "admin", 5);
  await adminLogin((await readBody(req, input)).password);
  return { ok: true };
});

export const DELETE = route(async () => {
  await adminLogout();
  return { ok: true };
});
