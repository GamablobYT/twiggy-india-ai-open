import type { PageState } from "@/agent/state";

export type Check = PageState & { replying: boolean };
export type Recovery =
  | { result: "answered" | "unfinished" | "not_sent"; state: Check }
  | { result: "offline"; state: null };

const EVERY_MS = 2000;
/** Checks in a row before giving up. A step is only stored once it ends, so a slow first step looks like nothing at first. */
const QUIET = 5, OFFLINE = 15, MOST = 70;

/**
 * Phones drop the connection when the screen locks, the app is switched or the signal goes.
 * The server finishes the reply anyway, so this finds out if the message arrived and waits
 * for its answer. It counts checks, not time, because a locked phone stops the page.
 * `before` is how many messages the server had stored when this one was sent.
 */
export async function recover(before: number, check: () => Promise<Check>, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<Recovery> {
  for (let tries = 0, quiet = 0, failed = 0; tries < MOST; tries++) {
    await wait(tries ? EVERY_MS : 500);
    const state = await check().catch(() => null);
    if (!state) {
      if (++failed === OFFLINE) break;
      continue;
    }
    failed = 0;
    const arrived = state.stored > before;
    if (arrived && state.answered) return { result: "answered", state };
    quiet = state.replying ? 0 : quiet + 1;
    if (quiet === QUIET) return { result: arrived ? "unfinished" : "not_sent", state };
  }
  return { result: "offline", state: null };
}

export const DROPPED = {
  unfinished: "The connection dropped before I could finish. Check your dabba, then tell me what's next.",
  not_sent: "The connection dropped and that message didn't go through. It's back in the message box, so you can send it again.",
  offline: "I can't reach Twiggy. When you're back online, reload this page to see if your message went through.",
};
