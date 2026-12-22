import { getMenu } from "@/core/catalogue";
import { readQuery, requireUser, route } from "@/core/http";
import { menuInput } from "@/core/schemas";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req, { params }: Ctx) =>
  getMenu(await requireUser(req), { ...readQuery(req, menuInput.omit({ restaurant_id: true })), restaurant_id: (await params).id }));
