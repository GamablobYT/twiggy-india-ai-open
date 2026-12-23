import { friendToken, rememberFriend } from "@/core/friend-cookie";
import { groupView, joinGroup, setFriendDish, setFriendDone } from "@/core/group";
import { rateLimit, readBody, route } from "@/core/http";
import { friendDishInput, friendDoneInput, joinInput } from "@/core/schemas";

type Ctx = { params: Promise<{ code: string }> };

export const GET = route(async (req, { params }: Ctx) => {
  rateLimit(req, "group", 600);
  const { code } = await params;
  return groupView(code, await friendToken(code));
});
export const POST = route(async (req, { params }: Ctx) => {
  rateLimit(req, "join", 20);
  const { code } = await params;
  const token = await joinGroup(code, await readBody(req, joinInput));
  await rememberFriend(code, token);
  return groupView(code, token);
});
export const PATCH = route(async (req, { params }: Ctx) => {
  rateLimit(req, "friend-dish", 300);
  const { code } = await params, token = await friendToken(code), body = await readBody(req, friendDoneInput.or(friendDishInput));
  return "done" in body ? setFriendDone(code, token, body.done) : setFriendDish(code, token, body);
});
