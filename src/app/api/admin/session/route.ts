import { z } from "zod";
import { adminLogin, adminLogout } from "@/core/admin";
import { rateLimit, readBody, route } from "@/core/http";

const input = z.object({ password: z.string().min(1).max(200) });

export const POST = route(async (req) => {
  rateLimit(req, "admin", 5);
  await adminLogin((await readBody(req, input)).password);
  return { ok: true };
});

export const DELETE = route(async () => {
  await adminLogout();
  return { ok: true };
});
