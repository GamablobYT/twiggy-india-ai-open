import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { onPostgres } from "@/db/dialect";
import { users } from "@/db/tables";
import { freshDb, makeUser } from "./helpers";

it.skipIf(onPostgres)("keeps other requests out of an open transaction", async () => {
  const db = await freshDb();
  const user = await makeUser();
  const rename = (name: string) => db.update(users).set({ name }).where(eq(users.id, user.id));
  const failing = db.transaction(async (tx) => {
    await tx.update(users).set({ name: "rolled back" }).where(eq(users.id, user.id));
    await new Promise((r) => setTimeout(r, 30));
    throw new Error("undo");
  });
  const outside = rename("kept");
  await expect(failing).rejects.toThrow("undo");
  await outside;
  expect((await db.select().from(users).where(eq(users.id, user.id)))[0]!.name).toBe("kept");
});
