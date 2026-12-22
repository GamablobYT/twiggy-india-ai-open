import { requireUser, route } from "@/core/http";
import { trackOrder } from "@/core/orders";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req, { params }: Ctx) => trackOrder(await requireUser(req), (await params).id));
