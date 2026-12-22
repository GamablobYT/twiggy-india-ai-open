import { requireUser, route } from "@/core/http";
import { cancelOrder } from "@/core/orders";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req, { params }: Ctx) => cancelOrder(await requireUser(req), (await params).id));
