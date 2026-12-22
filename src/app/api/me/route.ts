import { profileView, updateProfile } from "@/core/accounts";
import { readBody, requireUser, route } from "@/core/http";
import { profileInput } from "@/core/schemas";

export const GET = route(async (req) => profileView(await requireUser(req)));
export const PATCH = route(async (req) =>
  profileView(await updateProfile(await requireUser(req), await readBody(req, profileInput))));
