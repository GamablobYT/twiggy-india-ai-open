import { cookies } from "next/headers";

/** One cookie per group order, so a friend can be in two at once. Codes are letters and digits only. */
const nameFor = (code: string) => `twiggy_friend_${code.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20)}`;

export const friendToken = async (code: string) => (await cookies()).get(nameFor(code))?.value;

export async function rememberFriend(code: string, token: string) {
  (await cookies()).set(nameFor(code), token, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 86_400,
  });
}
