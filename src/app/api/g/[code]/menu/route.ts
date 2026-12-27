import { friendToken } from "@/core/friend-cookie";
import { groupMenu } from "@/core/group";
import { route } from "@/core/http";
import { addressOf, quickLimit } from "@/core/limits";

export const GET = route(async (req, { params }: { params: Promise<{ code: string }> }) => {
  quickLimit(`group:${addressOf(req)}`, 600);
  const { code } = await params;
  return groupMenu(code, await friendToken(code));
});
