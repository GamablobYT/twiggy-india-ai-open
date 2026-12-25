import { expect, it } from "vitest";
import { recover, type Check } from "@/app/_genie/recover";

const BEFORE = 4;
const saved = (stored: number, answered: boolean, replying: boolean) => ({ stored, answered, replying }) as Check;
/** Plays these answers to the page's checks. The last one repeats, and null is a failed request. */
const run = async (...answers: (Check | null)[]) => {
  let checks = 0;
  const { result } = await recover(BEFORE, async () => {
    const now = answers[Math.min(checks++, answers.length - 1)];
    if (!now) throw new TypeError("Load failed");
    return now;
  }, async () => {});
  return { result, checks };
};

it("shows a reply that was finished while the phone was away", async () => {
  expect(await run(saved(9, true, false))).toEqual({ result: "answered", checks: 1 });
});
it("waits for a reply that is still being written, however long it takes", async () => {
  const slow = [...Array(20)].map((_, i) => saved(i < 10 ? BEFORE : 7, i < 10, true));
  expect(await run(...slow, saved(9, true, false))).toEqual({ result: "answered", checks: 21 });
});
it("does not take the previous answer for this one", async () => {
  expect((await run(saved(BEFORE, true, false))).result).toBe("not_sent");
});
it("waits a while before it calls a message lost, because another server may have it", async () => {
  const quiet = saved(BEFORE, true, false);
  expect(await run(quiet, quiet, quiet, saved(9, true, false))).toEqual({ result: "answered", checks: 4 });
});
it("says when a reply stopped halfway", async () => {
  expect((await run(saved(7, false, false))).result).toBe("unfinished");
});
it("keeps trying through a bad signal, then gives up", async () => {
  expect(await run(null, null, null, saved(9, true, false))).toEqual({ result: "answered", checks: 4 });
  expect((await run(null)).result).toBe("offline");
});
