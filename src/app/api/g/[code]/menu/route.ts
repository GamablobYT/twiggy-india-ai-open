import { friendToken } from "@/core/friend-cookie";
import { groupMenu } from "@/core/group";
import { rateLimit, route } from "@/core/http";

export const GET = route(async (req, { params }: { params: Promise<{ code: string }> }) => {
  rateLimit(req, "group", 600);
  const { code } = await params;
  return groupMenu(code, await friendToken(code));
});
