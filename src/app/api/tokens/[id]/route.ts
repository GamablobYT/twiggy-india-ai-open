import { removeToken } from "@/core/accounts";
import { requireSession, route } from "@/core/http";

type Ctx = { params: Promise<{ id: string }> };

export const DELETE = route(async (_req, { params }: Ctx) => {
  await removeToken((await requireSession()).user, (await params).id);
  return { ok: true };
});
