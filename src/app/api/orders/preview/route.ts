import { readBody, requireUser, route } from "@/core/http";
import { previewOrder } from "@/core/orders";
import { previewInput } from "@/core/schemas";

export const POST = route(async (req) => previewOrder(await requireUser(req), await readBody(req, previewInput)));
