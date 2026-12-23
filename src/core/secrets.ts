import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newSecret = (prefix: string) => `${prefix}_${randomBytes(24).toString("base64url")}`;

const ID_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const shortId = (prefix: string, length: number) =>
  prefix + Array.from({ length }, () => ID_CHARS[randomInt(ID_CHARS.length)]).join("");
export const newOrderId = () => shortId("ORD-", 8);
/** Short enough for a small model to copy without mistakes. It lasts minutes and works for one user only. */
export const newConfirmationId = () => shortId("CNF-", 10);

/** The link is the only key to a group order, so this one is longer. */
export const newGroupId = () => shortId("", 12);

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scryptAsync(password, salt, 64)).toString("hex")}`;
}

export async function checkPassword(password: string, stored: string) {
  const [salt = "", hash = ""] = stored.split(":");
  const expected = Buffer.from(hash, "hex");
  const actual = await scryptAsync(password, Buffer.from(salt, "hex"), 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
