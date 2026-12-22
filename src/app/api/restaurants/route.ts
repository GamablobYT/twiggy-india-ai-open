import { searchRestaurants } from "@/core/catalogue";
import { readQuery, requireUser, route } from "@/core/http";
import { searchInput } from "@/core/schemas";

export const GET = route(async (req) => searchRestaurants(await requireUser(req), readQuery(req, searchInput)));
