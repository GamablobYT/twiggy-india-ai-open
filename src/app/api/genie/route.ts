import { after } from "next/server";
import { z } from "zod";
import { latestChat, newChat } from "@/agent/chat";
import { runTurn } from "@/agent/genie";
import { pageState } from "@/agent/state";
import { AppError } from "@/core/errors";
import { MAX_MESSAGE } from "@/core/rules";
import { readBody, requireUser, route } from "@/core/http";
import { DAY, rateLimit } from "@/core/limits";

export const maxDuration = 120;

const messageInput = z.object({ text: z.string().trim().min(1).max(MAX_MESSAGE) });

export const GET = route(async (req) => {
  const user = await requireUser(req);
  const replying = running.has((await latestChat(user.id)).id); // read first: a reply is saved before it leaves this list
  return { ...(await pageState(user)), replying };
});

/** Starts a new chat. The cart and orders stay as they are. */
export const DELETE = route(async (req) => {
  const user = await requireUser(req);
  await newChat(user.id);
  return pageState(user);
});

/** Streams Genie's reply as one JSON event per line. */
export const POST = route(async (req) => {
  const user = await requireUser(req);
  await rateLimit(req, "genie", 20);
  await rateLimit(req, "genie", 500, DAY); // each reply costs money
  const { text } = await readBody(req, messageInput);
  const chat = await latestChat(user.id);
  if (running.has(chat.id)) throw new AppError("BUSY", "Genie is still answering your last message.");

  const turn = runTurn(user, chat, text);
  running.add(chat.id);
  const encoder = new TextEncoder();
  const { promise: finished, resolve: finish } = Promise.withResolvers<void>();
  after(() => finished); // keeps the server awake for the rest of the reply when the page has gone
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      try {
        // If the page goes away the turn still finishes, so no half-done order is left unsaved.
        for await (const event of turn) {
          if (!open) continue;
          try { controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); } catch { open = false; }
        }
      } finally {
        running.delete(chat.id);
        finish();
        if (open) controller.close();
      }
    },
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
});

const running = new Set<string>();
