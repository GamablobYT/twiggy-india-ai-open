import { z } from "zod";
import { latestChat, loadMessages, stepDetails } from "@/agent/chat";
import { requireUser, route } from "@/core/http";

const input = z.object({ ids: z.string().min(1).max(4000).transform((s) => s.split(",")) });

/** What Genie called and what it got back, word for word, for steps of the user's current chat. */
export const GET = route(async (req) => {
  const user = await requireUser(req);
  const { ids } = input.parse(Object.fromEntries(new URL(req.url).searchParams));
  return stepDetails(await loadMessages((await latestChat(user.id)).id), ids);
});
